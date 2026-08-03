using System.Collections.Concurrent;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using System.Text;
using QuickChat.API.Data;
using QuickChat.API.Services;
using QuickChat.API.Hubs;

// Local secrets: load .env into process env before configuration is built.
LoadDotEnv(Path.Combine(Directory.GetCurrentDirectory(), ".env"));

var builder = WebApplication.CreateBuilder(args);

// Behind nginx/Caddy/cloud LB: trust X-Forwarded-Proto so HTTPS + WSS negotiate correctly.
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    // Cloud reverse proxies; tighten KnownProxies/Networks if you terminate TLS yourself.
    options.KnownNetworks.Clear();
    options.KnownProxies.Clear();
});

if (builder.Environment.IsDevelopment())
{
    builder.Services.AddEndpointsApiExplorer();
    builder.Services.AddSwaggerGen();
}

builder.Services.AddHttpContextAccessor();
builder.Services.AddHttpClient();

var corsOrigins = builder.Configuration.GetSection("Cors:AllowedOrigins").Get<string[]>()
    ?? Array.Empty<string>();
corsOrigins = corsOrigins
    .Where(o => !string.IsNullOrWhiteSpace(o))
    .Select(o => o.Trim().TrimEnd('/'))
    .Distinct(StringComparer.OrdinalIgnoreCase)
    .ToArray();

if (builder.Environment.IsProduction() &&
    corsOrigins.Any(o => o == "*" || o.Equals("AllowAll", StringComparison.OrdinalIgnoreCase)))
{
    throw new InvalidOperationException(
        "Production CORS must be an explicit origin allowlist. Remove '*' / AllowAll from Cors:AllowedOrigins " +
        "(set Cors__AllowedOrigins__0=https://your-app.example.com). Native mobile apps do not need wildcard CORS.");
}

builder.Services.AddCors(options =>
{
    // Development only — Expo Go / LAN / simulators (Production Loop P3: never use in Production).
    options.AddPolicy("AllowAll", policy =>
    {
        policy.SetIsOriginAllowed(_ => true)
              .AllowAnyMethod()
              .AllowAnyHeader()
              .AllowCredentials();
    });

    options.AddPolicy("Production", policy =>
    {
        if (corsOrigins.Length == 0)
        {
            // Native clients ignore CORS; browsers get no allowed origin.
            policy.SetIsOriginAllowed(_ => false)
                  .AllowAnyMethod()
                  .AllowAnyHeader();
        }
        else
        {
            policy.WithOrigins(corsOrigins)
                  .AllowAnyMethod()
                  .AllowAnyHeader()
                  .AllowCredentials();
        }
    });
});

var connectionString = builder.Configuration.GetConnectionString("DefaultConnection")
    ?? "Data Source=quickchat.db";
var isPostgres =
    connectionString.Contains("Host=", StringComparison.OrdinalIgnoreCase) ||
    connectionString.Contains("Server=", StringComparison.OrdinalIgnoreCase);

if (builder.Environment.IsProduction())
{
    if (!isPostgres)
    {
        throw new InvalidOperationException(
            "Production requires PostgreSQL. Set ConnectionStrings__DefaultConnection " +
            "(Host=...;Database=...;Username=...;Password=...) via environment or secret store. " +
            "SQLite is Development-only.");
    }

    if (connectionString.Contains("Password=postgres", StringComparison.OrdinalIgnoreCase) ||
        connectionString.Contains("Password=CHANGE_ME", StringComparison.OrdinalIgnoreCase))
    {
        throw new InvalidOperationException(
            "Production database password looks like a placeholder. Set a real ConnectionStrings__DefaultConnection.");
    }
}

builder.Services.AddDbContext<QuickChatDbContext>(options =>
{
    if (isPostgres)
        options.UseNpgsql(connectionString);
    else
        options.UseSqlite(connectionString);
});

var jwtSettings = builder.Configuration.GetSection("JwtSettings");
var secretKey = jwtSettings["SecretKey"]
    ?? throw new InvalidOperationException(
        "JWT SecretKey is not configured. Set JwtSettings__SecretKey via environment or user secrets.");
if (secretKey.Length < 32)
{
    throw new InvalidOperationException("JwtSettings:SecretKey must be at least 32 characters.");
}

if (builder.Environment.IsProduction())
{
    var placeholder = secretKey.Contains("change-this", StringComparison.OrdinalIgnoreCase)
        || secretKey.Contains("your-super-secret", StringComparison.OrdinalIgnoreCase)
        || secretKey.Contains("REPLACE_WITH_ENV", StringComparison.OrdinalIgnoreCase)
        || secretKey.Contains("CHANGE_ME", StringComparison.OrdinalIgnoreCase);
    if (placeholder)
    {
        throw new InvalidOperationException(
            "Production refuses the default JWT placeholder. Set JwtSettings__SecretKey to a long random secret " +
            "(env / Key Vault). Do not commit production secrets.");
    }
}

var issuer = jwtSettings["Issuer"];
var audience = jwtSettings["Audience"];
var key = Encoding.UTF8.GetBytes(secretKey);

builder.Services.AddAuthentication(options =>
{
    options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
    options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
})
.AddJwtBearer(options =>
{
    options.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuerSigningKey = true,
        IssuerSigningKey = new SymmetricSecurityKey(key),
        ValidateIssuer = true,
        ValidIssuer = issuer,
        ValidateAudience = true,
        ValidAudience = audience,
        ValidateLifetime = true,
        ClockSkew = TimeSpan.Zero
    };

    options.Events = new JwtBearerEvents
    {
        OnMessageReceived = context =>
        {
            var accessToken = context.Request.Query["access_token"];
            var path = context.HttpContext.Request.Path;
            if (!string.IsNullOrEmpty(accessToken) && path.StartsWithSegments("/hubs/chat"))
                context.Token = accessToken;
            return Task.CompletedTask;
        }
    };
});

var signalRBuilder = builder.Services.AddSignalR();
var redisConnection =
    builder.Configuration.GetConnectionString("Redis")
    ?? builder.Configuration["Redis:ConnectionString"];
if (!string.IsNullOrWhiteSpace(redisConnection))
{
    signalRBuilder.AddStackExchangeRedis(redisConnection, options =>
    {
        options.Configuration.ChannelPrefix = new StackExchange.Redis.RedisChannel(
            "QuickChat",
            StackExchange.Redis.RedisChannel.PatternMode.Literal);
    });
    Console.WriteLine("SignalR Redis backplane enabled (ConnectionStrings:Redis / Redis:ConnectionString).");
}
else
{
    Console.WriteLine("SignalR single-node mode (set ConnectionStrings__Redis for multi-instance scale-out).");
}

builder.Services.AddScoped<IJwtTokenService, JwtTokenService>();
builder.Services.AddScoped<IRefreshTokenService, RefreshTokenService>();
builder.Services.AddSingleton<IOtpThrottleService, OtpThrottleService>();
builder.Services.AddScoped<ISafetyService, SafetyService>();
builder.Services.AddScoped<IAuthService, AuthService>();
builder.Services.AddScoped<IUserService, UserService>();
builder.Services.AddScoped<IKeysService, KeysService>();
builder.Services.AddScoped<IMessagingService, MessagingService>();
builder.Services.AddSingleton<IMediaStorage, LocalMediaStorage>();
builder.Services.AddSingleton<IMediaUrlSigner, MediaUrlSigner>();
builder.Services.AddScoped<IMediaService, LocalMediaService>();
builder.Services.AddScoped<IPushService, ExpoPushService>();
builder.Services.AddScoped<ICallService, CallService>();
builder.Services.AddScoped<ICallEventNotifier, CallEventNotifier>();
builder.Services.AddSingleton<IIceServersService, IceServersService>();
builder.Services.AddScoped<IStatusService, StatusService>();
builder.Services.AddScoped<IHealthProbe, HealthProbe>();
builder.Services.AddScoped<IDiagnosticsService, DiagnosticsService>();
builder.Services.AddScoped<IDiagnosticsWriter>(sp => sp.GetRequiredService<IDiagnosticsService>());
builder.Services.AddHostedService<CallRingTimeoutWorker>();
builder.Services.AddHostedService<StatusExpiryWorker>();

// Production Loop P5 — TURN required when Calls:RequireTurn (Production sets true).
{
    var requireTurn = builder.Configuration.GetValue(
        "Calls:RequireTurn",
        builder.Environment.IsProduction());
    if (requireTurn)
    {
        var iceProbe = new IceServersService(
            builder.Configuration,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<IceServersService>.Instance);
        if (!iceProbe.HasValidTurn)
        {
            throw new InvalidOperationException(
                "Calls:RequireTurn is enabled but no credentialed TURN server is configured. " +
                "Set Turn__Cloudflare__KeyId + Turn__Cloudflare__ApiToken (preferred), " +
                "or Turn__Urls / Turn__Username / Turn__Credential (or IceServers__N__*). " +
                "For local LAN-only testing set Calls__RequireTurn=false (Development default).");
        }
    }
}

var smsProvider = builder.Configuration["Sms:Provider"] ?? "Dev";
if (builder.Environment.IsProduction())
{
    if (!string.Equals(smsProvider, "Twilio", StringComparison.OrdinalIgnoreCase))
    {
        throw new InvalidOperationException(
            "Production requires Sms:Provider=Twilio (Dev SMS is Development-only). Set Sms__Provider=Twilio and Sms__Twilio__* secrets.");
    }

    var sid = builder.Configuration["Sms:Twilio:AccountSid"];
    var token = builder.Configuration["Sms:Twilio:AuthToken"];
    var from = builder.Configuration["Sms:Twilio:FromNumber"];
    if (string.IsNullOrWhiteSpace(sid) || string.IsNullOrWhiteSpace(token) || string.IsNullOrWhiteSpace(from))
    {
        throw new InvalidOperationException(
            "Production Twilio credentials missing. Set Sms__Twilio__AccountSid, Sms__Twilio__AuthToken, Sms__Twilio__FromNumber.");
    }

    builder.Services.AddScoped<ISmsSender, TwilioSmsSender>();
}
else if (string.Equals(smsProvider, "Twilio", StringComparison.OrdinalIgnoreCase))
{
    builder.Services.AddScoped<ISmsSender, TwilioSmsSender>();
}
else
{
    builder.Services.AddScoped<ISmsSender, DevSmsSender>();
}

builder.Services.AddLogging();
builder.Services.AddControllers();

var app = builder.Build();

// Always Migrate — never delete the database on failure (Production Loop P1).
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<QuickChatDbContext>();
    var logger = scope.ServiceProvider.GetRequiredService<ILoggerFactory>().CreateLogger("DatabaseStartup");
    try
    {
        if (!db.Database.GetMigrations().Any())
        {
            throw new InvalidOperationException(
                "No EF Core migrations were found. Refusing EnsureCreated — add migrations and redeploy.");
        }

        if (!isPostgres)
            StampLegacySqliteMigrationsIfNeeded(db, logger);

        logger.LogInformation("Applying EF migrations ({Provider})…", isPostgres ? "PostgreSQL" : "SQLite");
        db.Database.Migrate();
        logger.LogInformation("EF migrations applied.");
    }
    catch (Exception ex)
    {
        logger.LogCritical(ex,
            "Database migrate failed. The database file/schema was NOT deleted. Fix migrations or restore from backup, then restart.");
        throw;
    }

    // Best-effort patches for legacy local SQLite DBs created before Phase4/Status migrations existed.
    if (!isPostgres)
    {
        try
        {
            EnsurePhase4SchemaAsync(db).GetAwaiter().GetResult();
            EnsureStatusSchemaAsync(db).GetAwaiter().GetResult();
            EnsureSafetySchemaAsync(db).GetAwaiter().GetResult();
            EnsureDiagnosticsSchemaAsync(db).GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Legacy SQLite schema patch skipped (non-fatal).");
        }
    }
}

/// <summary>
/// Local SQLite DBs often received Phase4/Status via Ensure*SchemaAsync before those EF migrations existed.
/// Stamp them applied so Migrate does not fail on duplicate columns — never deletes data.
/// </summary>
static void StampLegacySqliteMigrationsIfNeeded(QuickChatDbContext db, ILogger logger)
{
    try
    {
        db.Database.ExecuteSqlRaw(
            """
            CREATE TABLE IF NOT EXISTS "__EFMigrationsHistory" (
                "MigrationId" TEXT NOT NULL CONSTRAINT "PK___EFMigrationsHistory" PRIMARY KEY,
                "ProductVersion" TEXT NOT NULL
            );
            """);

        var conn = db.Database.GetDbConnection();
        if (conn.State != System.Data.ConnectionState.Open)
            db.Database.OpenConnection();

        static int ScalarInt(System.Data.Common.DbConnection connection, string sql)
        {
            using var cmd = connection.CreateCommand();
            cmd.CommandText = sql;
            var result = cmd.ExecuteScalar();
            return result is null or DBNull ? 0 : Convert.ToInt32(result);
        }

        var hasPushToken = ScalarInt(conn,
            "SELECT COUNT(*) FROM pragma_table_info('Devices') WHERE name = 'PushToken'") > 0;

        if (hasPushToken)
        {
            db.Database.ExecuteSqlRaw(
                """
                INSERT OR IGNORE INTO "__EFMigrationsHistory" ("MigrationId", "ProductVersion")
                VALUES ('20260730001500_Phase4MultiDevice', '8.0.11');
                """);
            logger.LogInformation("Stamped legacy SQLite migration Phase4MultiDevice (PushToken already present).");
        }

        var hasStatus = ScalarInt(conn,
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'StatusUpdates'") > 0;

        if (hasStatus)
        {
            db.Database.ExecuteSqlRaw(
                """
                INSERT OR IGNORE INTO "__EFMigrationsHistory" ("MigrationId", "ProductVersion")
                VALUES ('20260730210000_AddStatusUpdates', '8.0.11');
                """);
            logger.LogInformation("Stamped legacy SQLite migration AddStatusUpdates (table already present).");
        }

        var hasRefresh = ScalarInt(conn,
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'RefreshTokens'") > 0;
        if (hasRefresh)
        {
            db.Database.ExecuteSqlRaw(
                """
                INSERT OR IGNORE INTO "__EFMigrationsHistory" ("MigrationId", "ProductVersion")
                VALUES ('20260730220000_AddRefreshTokens', '8.0.11');
                """);
            logger.LogInformation("Stamped legacy SQLite migration AddRefreshTokens (table already present).");
        }

        var hasBlocks = ScalarInt(conn,
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'UserBlocks'") > 0;
        if (hasBlocks)
        {
            db.Database.ExecuteSqlRaw(
                """
                INSERT OR IGNORE INTO "__EFMigrationsHistory" ("MigrationId", "ProductVersion")
                VALUES ('20260730230000_AddSafetyP7', '8.0.11');
                """);
            logger.LogInformation("Stamped legacy SQLite migration AddSafetyP7 (tables already present).");
        }

        var hasDiag = ScalarInt(conn,
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'DiagnosticEvents'") > 0;
        if (hasDiag)
        {
            db.Database.ExecuteSqlRaw(
                """
                INSERT OR IGNORE INTO "__EFMigrationsHistory" ("MigrationId", "ProductVersion")
                VALUES ('20260801180000_AddDiagnosticEvents', '8.0.11');
                """);
            logger.LogInformation("Stamped legacy SQLite migration AddDiagnosticEvents (table already present).");
        }
    }
    catch (Exception ex)
    {
        logger.LogWarning(ex, "Legacy SQLite migration stamp skipped.");
    }
}

static async Task EnsurePhase4SchemaAsync(QuickChatDbContext db)
{
    try { await db.Database.ExecuteSqlRawAsync(@"ALTER TABLE Devices ADD COLUMN PushToken TEXT NULL"); }
    catch { /* exists */ }
    try { await db.Database.ExecuteSqlRawAsync(@"ALTER TABLE Devices ADD COLUMN LinkedAt TEXT NULL"); }
    catch { /* exists */ }

    await db.Database.ExecuteSqlRawAsync(@"
CREATE TABLE IF NOT EXISTS DeviceLinkSessions (
  Id TEXT NOT NULL PRIMARY KEY,
  UserId TEXT NOT NULL,
  Code TEXT NOT NULL,
  CreatedByClientDeviceId TEXT NOT NULL,
  CreatedAt TEXT NOT NULL,
  ExpiresAt TEXT NOT NULL,
  UsedAt TEXT NULL,
  ClaimedClientDeviceId TEXT NULL,
  FOREIGN KEY(UserId) REFERENCES Users(Id) ON DELETE CASCADE
);");
    await db.Database.ExecuteSqlRawAsync(
        @"CREATE INDEX IF NOT EXISTS IX_DeviceLinkSessions_Code ON DeviceLinkSessions(Code);");
}

static async Task EnsureStatusSchemaAsync(QuickChatDbContext db)
{
    await db.Database.ExecuteSqlRawAsync(@"
CREATE TABLE IF NOT EXISTS StatusUpdates (
  Id TEXT NOT NULL PRIMARY KEY,
  UserId TEXT NOT NULL,
  MediaUrl TEXT NOT NULL,
  MimeType TEXT NULL,
  Caption TEXT NULL,
  CreatedAt TEXT NOT NULL,
  ExpiresAt TEXT NOT NULL,
  FOREIGN KEY(UserId) REFERENCES Users(Id) ON DELETE CASCADE
);");
    await db.Database.ExecuteSqlRawAsync(
        @"CREATE INDEX IF NOT EXISTS IX_StatusUpdates_UserId_ExpiresAt ON StatusUpdates(UserId, ExpiresAt);");
    await db.Database.ExecuteSqlRawAsync(
        @"CREATE INDEX IF NOT EXISTS IX_StatusUpdates_ExpiresAt ON StatusUpdates(ExpiresAt);");
}

static async Task EnsureSafetySchemaAsync(QuickChatDbContext db)
{
    try { await db.Database.ExecuteSqlRawAsync(@"ALTER TABLE Users ADD COLUMN DeletedAt TEXT NULL"); }
    catch { /* exists */ }
    try { await db.Database.ExecuteSqlRawAsync(@"ALTER TABLE Users ADD COLUMN IsBanned INTEGER NOT NULL DEFAULT 0"); }
    catch { /* exists */ }

    await db.Database.ExecuteSqlRawAsync(@"
CREATE TABLE IF NOT EXISTS UserBlocks (
  Id TEXT NOT NULL PRIMARY KEY,
  BlockerId TEXT NOT NULL,
  BlockedUserId TEXT NOT NULL,
  CreatedAt TEXT NOT NULL,
  FOREIGN KEY(BlockerId) REFERENCES Users(Id) ON DELETE CASCADE,
  FOREIGN KEY(BlockedUserId) REFERENCES Users(Id) ON DELETE CASCADE
);");
    await db.Database.ExecuteSqlRawAsync(
        @"CREATE UNIQUE INDEX IF NOT EXISTS IX_UserBlocks_BlockerId_BlockedUserId ON UserBlocks(BlockerId, BlockedUserId);");

    await db.Database.ExecuteSqlRawAsync(@"
CREATE TABLE IF NOT EXISTS UserReports (
  Id TEXT NOT NULL PRIMARY KEY,
  ReporterId TEXT NOT NULL,
  ReportedUserId TEXT NOT NULL,
  MessageId TEXT NULL,
  Reason TEXT NOT NULL,
  Details TEXT NULL,
  CreatedAt TEXT NOT NULL,
  FOREIGN KEY(ReporterId) REFERENCES Users(Id) ON DELETE CASCADE,
  FOREIGN KEY(ReportedUserId) REFERENCES Users(Id) ON DELETE CASCADE
);");
    await db.Database.ExecuteSqlRawAsync(
        @"CREATE INDEX IF NOT EXISTS IX_UserReports_ReporterId_CreatedAt ON UserReports(ReporterId, CreatedAt);");
}

static async Task EnsureDiagnosticsSchemaAsync(QuickChatDbContext db)
{
    await db.Database.ExecuteSqlRawAsync(@"
CREATE TABLE IF NOT EXISTS DiagnosticEvents (
  Id TEXT NOT NULL PRIMARY KEY,
  Ts TEXT NOT NULL,
  Module TEXT NOT NULL,
  Level TEXT NOT NULL,
  Event TEXT NOT NULL,
  Source TEXT NOT NULL,
  UserId TEXT NULL,
  UserName TEXT NULL,
  DeviceId TEXT NULL,
  ConversationId TEXT NULL,
  CallId TEXT NULL,
  CorrelationId TEXT NULL,
  DetailJson TEXT NULL
);");
    await db.Database.ExecuteSqlRawAsync(
        @"CREATE INDEX IF NOT EXISTS IX_DiagnosticEvents_Module_Ts ON DiagnosticEvents(Module, Ts);");
    await db.Database.ExecuteSqlRawAsync(
        @"CREATE INDEX IF NOT EXISTS IX_DiagnosticEvents_Level_Ts ON DiagnosticEvents(Level, Ts);");
    await db.Database.ExecuteSqlRawAsync(
        @"CREATE INDEX IF NOT EXISTS IX_DiagnosticEvents_UserId_Ts ON DiagnosticEvents(UserId, Ts);");
}

app.UseForwardedHeaders();

// Swagger is Development-only (Production Loop P3).
if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI();
}

// Production Loop P4: block world-readable /uploads (media only via signed /api/media).
if (app.Environment.IsProduction())
{
    app.Use(async (context, next) =>
    {
        if (context.Request.Path.StartsWithSegments("/uploads"))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        await next();
    });
}

app.UseDefaultFiles();
app.UseStaticFiles();

// Simple in-memory rate limits for OTP, send, and upload
var rateBuckets = new ConcurrentDictionary<string, (int Count, DateTime WindowStart)>();
app.Use(async (context, next) =>
{
    static bool IsLimited(ConcurrentDictionary<string, (int Count, DateTime WindowStart)> buckets, string key, int max, TimeSpan window)
    {
        var now = DateTime.UtcNow;
        var entry = buckets.AddOrUpdate(key,
            _ => (1, now),
            (_, prev) => now - prev.WindowStart > window ? (1, now) : (prev.Count + 1, prev.WindowStart));
        return entry.Count > max;
    }

    var ip = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
    var path = context.Request.Path;
    var method = context.Request.Method;

    if (path.StartsWithSegments("/api/auth/send-otp") && method.Equals("POST", StringComparison.OrdinalIgnoreCase))
    {
        // Development: raise limit so back-to-back QA scripts (smoke + api + status + calls) do not 429.
        // Production: keep strict 10 / 15 minutes per IP.
        var otpMax = app.Environment.IsDevelopment() ? 200 : 10;
        if (IsLimited(rateBuckets, $"otp:{ip}", otpMax, TimeSpan.FromMinutes(15)))
        {
            context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
            await context.Response.WriteAsJsonAsync(new { success = false, message = "Too many OTP requests" });
            return;
        }
    }
    else if (path.StartsWithSegments("/api/messages/send") && method.Equals("POST", StringComparison.OrdinalIgnoreCase))
    {
        if (IsLimited(rateBuckets, $"send:{ip}", 120, TimeSpan.FromMinutes(1)))
        {
            context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
            await context.Response.WriteAsJsonAsync(new { success = false, message = "Sending too fast" });
            return;
        }
    }
    else if (path.StartsWithSegments("/api/media/upload") && method.Equals("POST", StringComparison.OrdinalIgnoreCase))
    {
        if (IsLimited(rateBuckets, $"upload:{ip}", 30, TimeSpan.FromMinutes(1)))
        {
            context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
            await context.Response.WriteAsJsonAsync(new { success = false, message = "Too many uploads" });
            return;
        }
    }

    await next();
});

app.UseCors(app.Environment.IsProduction() ? "Production" : "AllowAll");
app.UseAuthentication();
app.UseAuthorization();
app.MapControllers();
app.MapHub<ChatHub>("/hubs/chat");

// Liveness: process up. Readiness: DB + media (Production Loop P9).
app.MapGet("/health", () => Results.Ok(new { status = "healthy", timestamp = DateTime.UtcNow }));
app.MapGet("/health/ready", async (IHealthProbe probe) =>
{
    var result = await probe.ProbeAsync();
    return result.Status == "healthy"
        ? Results.Ok(result)
        : Results.Json(result, statusCode: StatusCodes.Status503ServiceUnavailable);
});

app.Run();

/// <summary>
/// Minimal .env loader (KEY=VALUE). Does not override variables already set in the process.
/// Used for local secrets such as Turn__Cloudflare__ApiToken.
/// </summary>
static void LoadDotEnv(string path)
{
    if (!File.Exists(path)) return;
    foreach (var raw in File.ReadAllLines(path))
    {
        var line = raw.Trim();
        if (line.Length == 0 || line.StartsWith('#')) continue;
        var eq = line.IndexOf('=');
        if (eq <= 0) continue;
        var key = line[..eq].Trim();
        var value = line[(eq + 1)..].Trim();
        if (value.Length >= 2 &&
            ((value.StartsWith('"') && value.EndsWith('"')) ||
             (value.StartsWith('\'') && value.EndsWith('\''))))
        {
            value = value[1..^1];
        }
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(key)))
            Environment.SetEnvironmentVariable(key, value);
    }
}

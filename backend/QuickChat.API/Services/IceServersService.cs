using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using QuickChat.API.DTOs;

namespace QuickChat.API.Services;

public interface IIceServersService
{
    /// <summary>Whether Production / ops require at least one credentialed TURN server.</summary>
    bool RequireTurn { get; }

    /// <summary>True when a non-placeholder turn:/turns: URL with username+credential is configured.</summary>
    bool HasValidTurn { get; }

    Task<IReadOnlyList<IceServerDto>> GetIceServersAsync(CancellationToken ct = default);
}

/// <summary>
/// Builds the ICE server list from IceServers[] + optional Turn:* env overrides.
/// Placeholders (YOUR_TURN_HOST) and credential-less TURN entries are stripped.
///
/// When Turn:Cloudflare is configured, short-lived TURN credentials are minted
/// per request from the Cloudflare Realtime API so no long-lived TURN secret is
/// ever shipped to a client. Results are cached until half their TTL elapses.
/// </summary>
public class IceServersService : IIceServersService
{
    /// <summary>
    /// Official Cloudflare Realtime TURN endpoint — returns an iceServers array
    /// ready for RTCPeerConnection (see generate-ice-servers docs).
    /// </summary>
    private const string CloudflareCredentialsUrl =
        "https://rtc.live.cloudflare.com/v1/turn/keys/{0}/credentials/generate-ice-servers";

    private readonly IConfiguration _configuration;
    private readonly ILogger<IceServersService> _logger;
    private readonly IHttpClientFactory? _httpClientFactory;

    private readonly SemaphoreSlim _cloudflareLock = new(1, 1);
    private List<IceServerDto>? _cloudflareCache;
    private DateTimeOffset _cloudflareCacheExpiresAt = DateTimeOffset.MinValue;

    public IceServersService(
        IConfiguration configuration,
        ILogger<IceServersService> logger,
        IHttpClientFactory? httpClientFactory = null)
    {
        _configuration = configuration;
        _logger = logger;
        _httpClientFactory = httpClientFactory;
    }

    public bool RequireTurn =>
        _configuration.GetValue("Calls:RequireTurn", false);

    public bool HasValidTurn =>
        IsCloudflareConfigured || GetConfiguredServers().Any(IsCredentialedTurn);

    private bool IsCloudflareConfigured =>
        !string.IsNullOrWhiteSpace(_configuration["Turn:Cloudflare:KeyId"]) &&
        !string.IsNullOrWhiteSpace(_configuration["Turn:Cloudflare:ApiToken"]);

    public async Task<IReadOnlyList<IceServerDto>> GetIceServersAsync(CancellationToken ct = default)
    {
        var servers = GetConfiguredServers();

        if (IsCloudflareConfigured)
        {
            var cloudflare = await GetCloudflareServersAsync(ct);
            foreach (var s in cloudflare)
            {
                if (!servers.Any(x => string.Equals(x.Urls, s.Urls, StringComparison.OrdinalIgnoreCase)))
                    servers.Add(s);
            }
        }

        if (servers.Count == 0)
        {
            _logger.LogWarning("No IceServers configured; falling back to public Google STUN only");
            return new[]
            {
                new IceServerDto { Urls = "stun:stun.l.google.com:19302" },
                new IceServerDto { Urls = "stun:stun1.l.google.com:19302" }
            };
        }

        return servers;
    }

    private async Task<List<IceServerDto>> GetCloudflareServersAsync(CancellationToken ct)
    {
        if (_cloudflareCache != null && DateTimeOffset.UtcNow < _cloudflareCacheExpiresAt)
            return _cloudflareCache;

        await _cloudflareLock.WaitAsync(ct);
        try
        {
            if (_cloudflareCache != null && DateTimeOffset.UtcNow < _cloudflareCacheExpiresAt)
                return _cloudflareCache;

            var fetched = await FetchCloudflareAsync(ct);
            if (fetched.Count > 0)
            {
                var ttl = _configuration.GetValue("Turn:Cloudflare:TtlSeconds", 86400);
                _cloudflareCache = fetched;
                _cloudflareCacheExpiresAt = DateTimeOffset.UtcNow.AddSeconds(Math.Max(60, ttl / 2));
            }

            // Serving a stale-but-valid list beats serving nothing if Cloudflare blips.
            return fetched.Count > 0 ? fetched : _cloudflareCache ?? new List<IceServerDto>();
        }
        finally
        {
            _cloudflareLock.Release();
        }
    }

    private async Task<List<IceServerDto>> FetchCloudflareAsync(CancellationToken ct)
    {
        var result = new List<IceServerDto>();
        if (_httpClientFactory == null) return result;

        var keyId = _configuration["Turn:Cloudflare:KeyId"]!.Trim();
        var apiToken = _configuration["Turn:Cloudflare:ApiToken"]!.Trim();
        var ttl = _configuration.GetValue("Turn:Cloudflare:TtlSeconds", 86400);

        try
        {
            var client = _httpClientFactory.CreateClient();
            client.Timeout = TimeSpan.FromSeconds(10);

            using var request = new HttpRequestMessage(
                HttpMethod.Post,
                string.Format(CloudflareCredentialsUrl, keyId));
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiToken);
            request.Content = new StringContent(
                JsonSerializer.Serialize(new { ttl }),
                Encoding.UTF8,
                "application/json");

            using var response = await client.SendAsync(request, ct);
            var body = await response.Content.ReadAsStringAsync(ct);

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogError(
                    "Cloudflare TURN credential request failed: {Status}",
                    (int)response.StatusCode);
                return result;
            }

            using var doc = JsonDocument.Parse(body);
            if (!doc.RootElement.TryGetProperty("iceServers", out var iceRoot))
                return result;

            // generate-ice-servers → array; legacy /credentials/generate → single object.
            IEnumerable<JsonElement> entries = iceRoot.ValueKind == JsonValueKind.Array
                ? iceRoot.EnumerateArray()
                : new[] { iceRoot };

            foreach (var ice in entries)
            {
                var username = ice.TryGetProperty("username", out var u) ? u.GetString() : null;
                var credential = ice.TryGetProperty("credential", out var c) ? c.GetString() : null;

                var urls = new List<string>();
                if (ice.TryGetProperty("urls", out var urlsEl))
                {
                    if (urlsEl.ValueKind == JsonValueKind.Array)
                        urls.AddRange(urlsEl.EnumerateArray().Select(x => x.GetString() ?? "").Where(x => x.Length > 0));
                    else if (urlsEl.ValueKind == JsonValueKind.String)
                        urls.Add(urlsEl.GetString() ?? "");
                }

                foreach (var url in urls.Where(x => !string.IsNullOrWhiteSpace(x)))
                {
                    var trimmed = url.Trim();
                    // Cloudflare recommends skipping DNS port 53 for many mobile/browser clients.
                    // Match ":53" / ":53?" only — not ":5349" (TURNS).
                    if (IsDnsPort53(trimmed))
                        continue;

                    var isTurn = IsTurnUrl(trimmed);
                    result.Add(new IceServerDto
                    {
                        Urls = trimmed,
                        Username = isTurn ? username : null,
                        Credential = isTurn ? credential : null
                    });
                }
            }

            _logger.LogInformation(
                "Cloudflare TURN credentials minted: {Count} ICE URLs, ttl={Ttl}s", result.Count, ttl);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Cloudflare TURN credential request threw");
        }

        return result;
    }

    private List<IceServerDto> GetConfiguredServers()
    {
        var servers = _configuration.GetSection("IceServers").GetChildren()
            .Select(MapSection)
            .Where(IsUsable)
            .ToList();

        // Dedicated Turn:* env (ops-friendly) — append if not already present.
        foreach (var turn in ReadTurnSection())
        {
            if (!servers.Any(s => string.Equals(s.Urls, turn.Urls, StringComparison.OrdinalIgnoreCase)))
                servers.Add(turn);
        }

        return servers;
    }

    private IEnumerable<IceServerDto> ReadTurnSection()
    {
        var turn = _configuration.GetSection("Turn");
        var urls = turn["Urls"];
        var urlsTcp = turn["UrlsTcp"];
        var username = turn["Username"];
        var credential = turn["Credential"];

        if (string.IsNullOrWhiteSpace(username) || string.IsNullOrWhiteSpace(credential))
            yield break;

        if (!string.IsNullOrWhiteSpace(urls) && IsUsable(new IceServerDto
            {
                Urls = urls.Trim(),
                Username = username,
                Credential = credential
            }))
        {
            yield return new IceServerDto
            {
                Urls = urls.Trim(),
                Username = username.Trim(),
                Credential = credential.Trim()
            };
        }

        if (!string.IsNullOrWhiteSpace(urlsTcp) && IsUsable(new IceServerDto
            {
                Urls = urlsTcp.Trim(),
                Username = username,
                Credential = credential
            }))
        {
            yield return new IceServerDto
            {
                Urls = urlsTcp.Trim(),
                Username = username.Trim(),
                Credential = credential.Trim()
            };
        }
    }

    private static IceServerDto MapSection(IConfigurationSection s) => new()
    {
        Urls = (s["Urls"] ?? "").Trim(),
        Username = string.IsNullOrWhiteSpace(s["Username"]) ? null : s["Username"]!.Trim(),
        Credential = string.IsNullOrWhiteSpace(s["Credential"]) ? null : s["Credential"]!.Trim()
    };

    private static bool IsUsable(IceServerDto s)
    {
        if (string.IsNullOrWhiteSpace(s.Urls)) return false;
        if (s.Urls.Contains("YOUR_TURN", StringComparison.OrdinalIgnoreCase)) return false;
        if (s.Urls.Contains("CHANGE_ME", StringComparison.OrdinalIgnoreCase)) return false;
        if (IsTurnUrl(s.Urls) && (string.IsNullOrEmpty(s.Username) || string.IsNullOrEmpty(s.Credential)))
            return false;
        if (IsTurnUrl(s.Urls) &&
            (string.Equals(s.Username, "CHANGE_ME", StringComparison.OrdinalIgnoreCase) ||
             string.Equals(s.Credential, "CHANGE_ME", StringComparison.OrdinalIgnoreCase)))
            return false;
        return true;
    }

    private static bool IsTurnUrl(string urls) =>
        urls.StartsWith("turn:", StringComparison.OrdinalIgnoreCase) ||
        urls.StartsWith("turns:", StringComparison.OrdinalIgnoreCase);

    /// <summary>True for host:53 or host:53?... — not :5349 / :5300 etc.</summary>
    private static bool IsDnsPort53(string url)
    {
        var idx = url.IndexOf(":53", StringComparison.Ordinal);
        while (idx >= 0)
        {
            var after = idx + 3;
            if (after >= url.Length)
                return true;
            var c = url[after];
            if (c is '?' or '/' or '#' or '&')
                return true;
            // Digit after ":53" means a longer port (e.g. 5349).
            if (char.IsDigit(c))
            {
                idx = url.IndexOf(":53", after, StringComparison.Ordinal);
                continue;
            }
            return true;
        }
        return false;
    }

    private static bool IsCredentialedTurn(IceServerDto s) =>
        IsTurnUrl(s.Urls) && !string.IsNullOrEmpty(s.Username) && !string.IsNullOrEmpty(s.Credential);
}

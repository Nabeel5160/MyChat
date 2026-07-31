namespace QuickChat.API.Services;

public interface ISmsSender
{
    Task SendAsync(string phoneNumber, string message);
}

public class DevSmsSender : ISmsSender
{
    private readonly ILogger<DevSmsSender> _logger;

    public DevSmsSender(ILogger<DevSmsSender> logger)
    {
        _logger = logger;
    }

    public Task SendAsync(string phoneNumber, string message)
    {
        // Development only — full body logged so local OTP testing works without Twilio.
        _logger.LogInformation("DEV SMS to {Phone}: {Message}", phoneNumber, message);
        return Task.CompletedTask;
    }
}

public class TwilioSmsSender : ISmsSender
{
    private readonly IConfiguration _configuration;
    private readonly ILogger<TwilioSmsSender> _logger;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IHostEnvironment _env;

    public TwilioSmsSender(
        IConfiguration configuration,
        ILogger<TwilioSmsSender> logger,
        IHttpClientFactory httpClientFactory,
        IHostEnvironment env)
    {
        _configuration = configuration;
        _logger = logger;
        _httpClientFactory = httpClientFactory;
        _env = env;
    }

    public async Task SendAsync(string phoneNumber, string message)
    {
        var accountSid = _configuration["Sms:Twilio:AccountSid"];
        var authToken = _configuration["Sms:Twilio:AuthToken"];
        var from = _configuration["Sms:Twilio:FromNumber"];
        if (string.IsNullOrWhiteSpace(accountSid) || string.IsNullOrWhiteSpace(authToken) || string.IsNullOrWhiteSpace(from))
        {
            if (_env.IsProduction())
                throw new InvalidOperationException("Twilio is not configured (Sms__Twilio__* required in Production).");

            _logger.LogWarning("Twilio not configured; refusing to log OTP body. Configure Sms:Twilio or use Sms:Provider=Dev in Development.");
            throw new InvalidOperationException("Twilio is not configured");
        }

        var client = _httpClientFactory.CreateClient();
        var auth = Convert.ToBase64String(System.Text.Encoding.ASCII.GetBytes($"{accountSid}:{authToken}"));
        client.DefaultRequestHeaders.Authorization =
            new System.Net.Http.Headers.AuthenticationHeaderValue("Basic", auth);

        var content = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["To"] = phoneNumber,
            ["From"] = from,
            ["Body"] = message
        });

        var response = await client.PostAsync(
            $"https://api.twilio.com/2010-04-01/Accounts/{accountSid}/Messages.json", content);
        if (!response.IsSuccessStatusCode)
        {
            // Do not log response body if it might echo content — status only.
            _logger.LogError("Twilio SMS failed with status {Status}", response.StatusCode);
            throw new InvalidOperationException("Failed to send SMS");
        }

        _logger.LogInformation("Twilio SMS accepted for phone ending {Suffix}",
            phoneNumber.Length <= 4 ? "****" : phoneNumber[^4..]);
    }
}

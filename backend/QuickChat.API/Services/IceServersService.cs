using QuickChat.API.DTOs;

namespace QuickChat.API.Services;

public interface IIceServersService
{
    /// <summary>Whether Production / ops require at least one credentialed TURN server.</summary>
    bool RequireTurn { get; }

    /// <summary>True when a non-placeholder turn:/turns: URL with username+credential is configured.</summary>
    bool HasValidTurn { get; }

    IReadOnlyList<IceServerDto> GetIceServers();
}

/// <summary>
/// Builds the ICE server list from IceServers[] + optional Turn:* env overrides.
/// Placeholders (YOUR_TURN_HOST) and credential-less TURN entries are stripped.
/// </summary>
public class IceServersService : IIceServersService
{
    private readonly IConfiguration _configuration;
    private readonly ILogger<IceServersService> _logger;

    public IceServersService(IConfiguration configuration, ILogger<IceServersService> logger)
    {
        _configuration = configuration;
        _logger = logger;
    }

    public bool RequireTurn =>
        _configuration.GetValue("Calls:RequireTurn", false);

    public bool HasValidTurn => GetConfiguredServers().Any(IsCredentialedTurn);

    public IReadOnlyList<IceServerDto> GetIceServers()
    {
        var servers = GetConfiguredServers();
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

    private static bool IsCredentialedTurn(IceServerDto s) =>
        IsTurnUrl(s.Urls) && !string.IsNullOrEmpty(s.Username) && !string.IsNullOrEmpty(s.Credential);
}

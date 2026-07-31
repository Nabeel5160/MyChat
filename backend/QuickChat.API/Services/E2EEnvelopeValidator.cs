using System.Text.Json;

namespace QuickChat.API.Services;

/// <summary>
/// Validates versioned multi-device E2E envelopes without decrypting.
/// Wire format must match mobile <c>MultiDeviceMessageEnvelope</c> (v=1).
/// Per-device <c>body</c> is an opaque JSON string (ciphertext fields inside).
/// </summary>
public static class E2EEnvelopeValidator
{
    private static readonly HashSet<string> AllowedPayloadKinds = new(StringComparer.Ordinal)
    {
        "text", "media", "senderKeyDistribution"
    };

    /// <summary>
    /// Call-lifecycle lines posted by the server into an E2E chat (not user ciphertext).
    /// </summary>
    public static bool IsAllowedSystemPlaintext(string? content)
    {
        if (string.IsNullOrWhiteSpace(content) || content.Length > 80) return false;
        var c = content.Trim();
        return c.StartsWith("Missed ", StringComparison.OrdinalIgnoreCase)
            || c.StartsWith("Declined ", StringComparison.OrdinalIgnoreCase)
            || c.StartsWith("Cancelled ", StringComparison.OrdinalIgnoreCase)
            || c.EndsWith(" call ended", StringComparison.OrdinalIgnoreCase)
            || c.Equals("Voice call", StringComparison.OrdinalIgnoreCase)
            || c.Equals("Video call", StringComparison.OrdinalIgnoreCase);
    }

    public static bool TryValidate(string? content, string? expectedSenderDeviceId, out string error)
    {
        error = string.Empty;
        if (string.IsNullOrWhiteSpace(content))
        {
            error = "E2E message Content must be a non-empty envelope JSON.";
            return false;
        }

        if (content.Length > 512_000)
        {
            error = "E2E envelope exceeds maximum size.";
            return false;
        }

        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(content);
        }
        catch (JsonException)
        {
            error = "E2E Content must be valid JSON envelope (v=1).";
            return false;
        }

        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                error = "E2E envelope must be a JSON object.";
                return false;
            }

            if (!root.TryGetProperty("v", out var vEl) || vEl.ValueKind != JsonValueKind.Number || vEl.GetInt32() != 1)
            {
                error = "E2E envelope requires \"v\": 1.";
                return false;
            }

            if (!root.TryGetProperty("senderDeviceId", out var senderEl) ||
                senderEl.ValueKind != JsonValueKind.String ||
                string.IsNullOrWhiteSpace(senderEl.GetString()))
            {
                error = "E2E envelope requires senderDeviceId.";
                return false;
            }

            var envelopeSender = senderEl.GetString()!.Trim();
            if (!string.IsNullOrWhiteSpace(expectedSenderDeviceId) &&
                !string.Equals(envelopeSender, expectedSenderDeviceId.Trim(), StringComparison.Ordinal))
            {
                error = "senderDeviceId does not match envelope.senderDeviceId.";
                return false;
            }

            if (!root.TryGetProperty("payloadKind", out var kindEl) ||
                kindEl.ValueKind != JsonValueKind.String ||
                !AllowedPayloadKinds.Contains(kindEl.GetString() ?? ""))
            {
                error = "E2E envelope payloadKind must be text, media, or senderKeyDistribution.";
                return false;
            }

            if (!root.TryGetProperty("envelopes", out var listEl) || listEl.ValueKind != JsonValueKind.Array)
            {
                error = "E2E envelope requires a non-empty envelopes array.";
                return false;
            }

            var count = listEl.GetArrayLength();
            if (count == 0 || count > 64)
            {
                error = "E2E envelopes array must contain 1–64 device envelopes.";
                return false;
            }

            foreach (var item in listEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                {
                    error = "Each device envelope must be an object.";
                    return false;
                }

                if (!item.TryGetProperty("recipientDeviceId", out var rid) ||
                    rid.ValueKind != JsonValueKind.String ||
                    string.IsNullOrWhiteSpace(rid.GetString()))
                {
                    error = "Device envelope requires recipientDeviceId.";
                    return false;
                }

                if (!item.TryGetProperty("type", out var typeEl) || typeEl.ValueKind != JsonValueKind.Number)
                {
                    error = "Device envelope requires numeric type (1–4).";
                    return false;
                }

                var type = typeEl.GetInt32();
                if (type is < 1 or > 4)
                {
                    error = "Device envelope type must be 1–4.";
                    return false;
                }

                if (!item.TryGetProperty("body", out var bodyEl) ||
                    bodyEl.ValueKind != JsonValueKind.String ||
                    string.IsNullOrWhiteSpace(bodyEl.GetString()))
                {
                    error = "Device envelope requires non-empty body.";
                    return false;
                }

                var body = bodyEl.GetString()!;
                if (body.Length > 256_000)
                {
                    error = "Device envelope body exceeds maximum size.";
                    return false;
                }

                // Mobile sends JSON ciphertext wrappers (not raw base64).
                var trimmed = body.TrimStart();
                if (trimmed.Length == 0 || trimmed[0] != '{')
                {
                    error = "Device envelope body must be opaque JSON ciphertext.";
                    return false;
                }

                try
                {
                    using var inner = JsonDocument.Parse(body);
                    if (inner.RootElement.ValueKind != JsonValueKind.Object)
                    {
                        error = "Device envelope body must be a JSON object.";
                        return false;
                    }
                }
                catch (JsonException)
                {
                    error = "Device envelope body must be valid opaque JSON.";
                    return false;
                }
            }
        }

        return true;
    }
}

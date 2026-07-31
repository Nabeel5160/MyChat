namespace QuickChat.API.Models;

public enum ConversationType
{
    Direct = 0,
    Group = 1
}

public enum ParticipantRole
{
    Member = 0,
    Admin = 1
}

public enum MediaType
{
    None = 0,
    Image = 1,
    File = 2,
    Voice = 3
}

/// <summary>Conversation encryption mode. New DMs default to E2E when both peers have keys.</summary>
public enum EncryptionMode
{
    Plaintext = 0,
    E2E = 1
}

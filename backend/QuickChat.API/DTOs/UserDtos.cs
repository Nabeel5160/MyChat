namespace QuickChat.API.DTOs;

public class UserDto
{
    public Guid Id { get; set; }
    public string PhoneNumber { get; set; } = string.Empty;
    public string FullName { get; set; } = string.Empty;
    public string? ProfilePictureUrl { get; set; }
    public string? Status { get; set; }
    public bool IsPhoneVerified { get; set; }
    public bool IsOnline { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime? LastSeenAt { get; set; }
}

public class UpdateProfileRequest
{
    public string FullName { get; set; } = string.Empty;
    public string? Status { get; set; }
    public string? ProfilePictureUrl { get; set; }
}

public class SearchUsersResponse
{
    public List<UserDto> Users { get; set; } = new();
}

public class ContactDto
{
    public Guid Id { get; set; }
    public UserDto ContactUser { get; set; } = null!;
    public DateTime CreatedAt { get; set; }
}

public class AddContactRequest
{
    public Guid ContactUserId { get; set; }
}

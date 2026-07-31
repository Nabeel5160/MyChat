using System.ComponentModel.DataAnnotations;

namespace QuickChat.API.Models;

public class OtpVerification
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    [Phone]
    public string PhoneNumber { get; set; } = string.Empty;

    [Required]
    public string OtpCode { get; set; } = string.Empty;

    public int Attempts { get; set; } = 0;

    public DateTime ExpiresAt { get; set; }

    public bool IsUsed { get; set; } = false;

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

using BC = BCrypt.Net.BCrypt;
using QuickChat.API.Data;
using QuickChat.API.Models;
using Microsoft.EntityFrameworkCore;

namespace QuickChat.API.Services;

public interface IAuthService
{
    /// <summary>Otp is only populated in Development for local testing — never in Production.</summary>
    Task<(bool Success, string Message, string? Otp)> SendOtpAsync(string phoneNumber);
    Task<(bool Success, string Message, User? User)> VerifyOtpAsync(string phoneNumber, string otp, string fullName);
    Task<(bool Success, string Message, User? User)> LoginAsync(string phoneNumber, string password);
    Task<bool> RegisterAsync(string phoneNumber, string fullName, string password);
}

public class AuthService : IAuthService
{
    private readonly QuickChatDbContext _context;
    private readonly ISmsSender _smsSender;
    private readonly IOtpThrottleService _otpThrottle;
    private readonly IHostEnvironment _env;
    private readonly ILogger<AuthService> _logger;

    public AuthService(
        QuickChatDbContext context,
        ISmsSender smsSender,
        IOtpThrottleService otpThrottle,
        IHostEnvironment env,
        ILogger<AuthService> logger)
    {
        _context = context;
        _smsSender = smsSender;
        _otpThrottle = otpThrottle;
        _env = env;
        _logger = logger;
    }

    public async Task<(bool Success, string Message, string? Otp)> SendOtpAsync(string phoneNumber)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(phoneNumber) || phoneNumber.Length < 10)
            {
                return (false, "Invalid phone number format", null);
            }

            if (!_otpThrottle.TryAcquire(phoneNumber, maxRequests: 5, window: TimeSpan.FromMinutes(15)))
            {
                return (false, "Too many OTP requests for this number. Try again later.", null);
            }

            var otp = GenerateOtp();
            var expiresAt = DateTime.UtcNow.AddMinutes(5);

            var existingOtp = await _context.OtpVerifications
                .FirstOrDefaultAsync(o => o.PhoneNumber == phoneNumber && !o.IsUsed);

            if (existingOtp != null)
            {
                existingOtp.OtpCode = otp;
                existingOtp.ExpiresAt = expiresAt;
                existingOtp.Attempts = 0;
                existingOtp.CreatedAt = DateTime.UtcNow;
            }
            else
            {
                _context.OtpVerifications.Add(new OtpVerification
                {
                    Id = Guid.NewGuid(),
                    PhoneNumber = phoneNumber,
                    OtpCode = otp,
                    ExpiresAt = expiresAt,
                    CreatedAt = DateTime.UtcNow
                });
            }

            await _context.SaveChangesAsync();
            await _smsSender.SendAsync(phoneNumber, $"Your QuickChat code is {otp}");

            _logger.LogInformation("OTP dispatched for phone ending {Suffix}", PhoneSuffix(phoneNumber));

            // Never return OTP in Production. Development may echo for Expo Go testing.
            var returnOtp = _env.IsDevelopment() ? otp : null;
            return (true, "OTP sent successfully", returnOtp);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error sending OTP for phone ending {Suffix}", PhoneSuffix(phoneNumber));
            return (false, "Error sending OTP", null);
        }
    }

    public async Task<(bool Success, string Message, User? User)> VerifyOtpAsync(string phoneNumber, string otp, string fullName)
    {
        try
        {
            var otpRecord = await _context.OtpVerifications
                .FirstOrDefaultAsync(o => o.PhoneNumber == phoneNumber && !o.IsUsed);

            if (otpRecord == null)
                return (false, "OTP not found or expired", null);

            if (otpRecord.ExpiresAt < DateTime.UtcNow)
                return (false, "OTP expired", null);

            if (otpRecord.Attempts >= 5)
                return (false, "Too many failed attempts", null);

            if (otpRecord.OtpCode != otp)
            {
                otpRecord.Attempts++;
                await _context.SaveChangesAsync();
                return (false, "Invalid OTP", null);
            }

            otpRecord.IsUsed = true;

            var existingUser = await _context.Users.FirstOrDefaultAsync(u => u.PhoneNumber == phoneNumber);
            if (existingUser is { IsBanned: true })
                return (false, "Account suspended", null);

            User user;
            if (existingUser != null)
            {
                existingUser.IsPhoneVerified = true;
                existingUser.UpdatedAt = DateTime.UtcNow;
                if (!string.IsNullOrWhiteSpace(fullName)) existingUser.FullName = fullName;
                user = existingUser;
            }
            else
            {
                user = new User
                {
                    Id = Guid.NewGuid(),
                    PhoneNumber = phoneNumber,
                    FullName = string.IsNullOrWhiteSpace(fullName) ? phoneNumber : fullName,
                    IsPhoneVerified = true,
                    PasswordHash = BC.HashPassword(""),
                    CreatedAt = DateTime.UtcNow,
                    UpdatedAt = DateTime.UtcNow
                };
                _context.Users.Add(user);
            }

            await _context.SaveChangesAsync();
            return (true, "Phone verified successfully", user);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error verifying OTP for phone ending {Suffix}", PhoneSuffix(phoneNumber));
            return (false, "Error verifying OTP", null);
        }
    }

    public async Task<(bool Success, string Message, User? User)> LoginAsync(string phoneNumber, string password)
    {
        try
        {
            var user = await _context.Users.FirstOrDefaultAsync(u => u.PhoneNumber == phoneNumber);
            if (user == null) return (false, "User not found", null);
            if (!user.IsPhoneVerified) return (false, "Phone number not verified", null);
            if (user.IsBanned) return (false, "Account suspended", null);
            if (!BC.Verify(password, user.PasswordHash)) return (false, "Invalid password", null);

            user.LastSeenAt = DateTime.UtcNow;
            await _context.SaveChangesAsync();
            return (true, "Login successful", user);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error logging in");
            return (false, "Error logging in", null);
        }
    }

    public async Task<bool> RegisterAsync(string phoneNumber, string fullName, string password)
    {
        try
        {
            if (await _context.Users.AnyAsync(u => u.PhoneNumber == phoneNumber)) return false;

            _context.Users.Add(new User
            {
                Id = Guid.NewGuid(),
                PhoneNumber = phoneNumber,
                FullName = fullName,
                PasswordHash = BC.HashPassword(password),
                IsPhoneVerified = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow
            });
            await _context.SaveChangesAsync();
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error registering user");
            return false;
        }
    }

    private static string GenerateOtp() => Random.Shared.Next(100000, 999999).ToString();

    private static string PhoneSuffix(string phone)
    {
        var digits = new string((phone ?? "").Where(char.IsDigit).ToArray());
        return digits.Length <= 4 ? "****" : digits[^4..];
    }
}

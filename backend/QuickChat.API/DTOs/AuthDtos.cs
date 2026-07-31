namespace QuickChat.API.DTOs;

public class SendOtpRequest
{
    public string PhoneNumber { get; set; } = string.Empty;
}

public class VerifyOtpRequest
{
    public string PhoneNumber { get; set; } = string.Empty;
    public string Otp { get; set; } = string.Empty;
    public string FullName { get; set; } = string.Empty;
}

/// <summary>Unified auth success payload (verify-otp, login, refresh).</summary>
public class AuthTokenResponse
{
    public bool Success { get; set; }
    public string Message { get; set; } = string.Empty;
    public string? Token { get; set; }
    public string? RefreshToken { get; set; }
    public UserDto? User { get; set; }
}

[Obsolete("Use AuthTokenResponse")]
public class VerifyOtpResponse : AuthTokenResponse;

[Obsolete("Use AuthTokenResponse")]
public class LoginResponse : AuthTokenResponse;

public class RefreshTokenRequest
{
    public string RefreshToken { get; set; } = string.Empty;
}

public class LogoutRequest
{
    public string? RefreshToken { get; set; }
}

public class LoginRequest
{
    public string PhoneNumber { get; set; } = string.Empty;
    public string Password { get; set; } = string.Empty;
}

public class RegisterRequest
{
    public string PhoneNumber { get; set; } = string.Empty;
    public string FullName { get; set; } = string.Empty;
    public string Password { get; set; } = string.Empty;
}

public class GenericResponse
{
    public bool Success { get; set; }
    public string Message { get; set; } = string.Empty;
}

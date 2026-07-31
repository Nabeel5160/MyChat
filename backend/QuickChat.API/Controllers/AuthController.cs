using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/[controller]")]
public class AuthController : ControllerBase
{
    private readonly IAuthService _authService;
    private readonly IJwtTokenService _jwtTokenService;
    private readonly IRefreshTokenService _refreshTokenService;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ILogger<AuthController> _logger;

    public AuthController(
        IAuthService authService,
        IJwtTokenService jwtTokenService,
        IRefreshTokenService refreshTokenService,
        IMediaUrlSigner mediaUrlSigner,
        ILogger<AuthController> logger)
    {
        _authService = authService;
        _jwtTokenService = jwtTokenService;
        _refreshTokenService = refreshTokenService;
        _mediaUrlSigner = mediaUrlSigner;
        _logger = logger;
    }

    [HttpPost("send-otp")]
    public async Task<IActionResult> SendOtp([FromBody] SendOtpRequest request)
    {
        try
        {
            var (success, message, otp) = await _authService.SendOtpAsync(request.PhoneNumber);
            // Never put OTP in the payload unless Development returned one (AuthService gates this).
            var payload = new Dictionary<string, object?>
            {
                ["success"] = success,
                ["message"] = message
            };
            if (otp != null) payload["otp"] = otp;
            return Ok(payload);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in SendOtp");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpPost("verify-otp")]
    public async Task<IActionResult> VerifyOtp([FromBody] VerifyOtpRequest request)
    {
        try
        {
            var (success, message, user) = await _authService.VerifyOtpAsync(request.PhoneNumber, request.Otp, request.FullName);

            if (!success || user == null)
            {
                return Ok(new AuthTokenResponse { Success = false, Message = message });
            }

            var access = _jwtTokenService.GenerateToken(user);
            var refresh = await _refreshTokenService.IssueAsync(user.Id);

            return Ok(new AuthTokenResponse
            {
                Success = true,
                Message = message,
                Token = access,
                RefreshToken = refresh,
                User = MapUserToDto(user)
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in VerifyOtp");
            return StatusCode(500, new AuthTokenResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpPost("login")]
    public async Task<IActionResult> Login([FromBody] LoginRequest request)
    {
        try
        {
            var (success, message, user) = await _authService.LoginAsync(request.PhoneNumber, request.Password);

            if (!success || user == null)
            {
                return Ok(new AuthTokenResponse { Success = false, Message = message });
            }

            var access = _jwtTokenService.GenerateToken(user);
            var refresh = await _refreshTokenService.IssueAsync(user.Id);

            return Ok(new AuthTokenResponse
            {
                Success = true,
                Message = message,
                Token = access,
                RefreshToken = refresh,
                User = MapUserToDto(user)
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in Login");
            return StatusCode(500, new AuthTokenResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpPost("refresh")]
    public async Task<IActionResult> Refresh([FromBody] RefreshTokenRequest request)
    {
        try
        {
            var rotated = await _refreshTokenService.RotateAsync(request.RefreshToken);
            if (rotated == null)
            {
                return Unauthorized(new AuthTokenResponse { Success = false, Message = "Invalid or expired refresh token" });
            }

            var (user, access, refresh) = rotated.Value;
            return Ok(new AuthTokenResponse
            {
                Success = true,
                Message = "Token refreshed",
                Token = access,
                RefreshToken = refresh,
                User = MapUserToDto(user)
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in Refresh");
            return StatusCode(500, new AuthTokenResponse { Success = false, Message = "Internal server error" });
        }
    }

    [Authorize]
    [HttpPost("logout")]
    public async Task<IActionResult> Logout([FromBody] LogoutRequest? request)
    {
        try
        {
            if (!string.IsNullOrWhiteSpace(request?.RefreshToken))
            {
                await _refreshTokenService.RevokeAsync(request.RefreshToken);
            }
            else
            {
                var userId = User.FindFirstValue(ClaimTypes.NameIdentifier);
                if (Guid.TryParse(userId, out var id))
                    await _refreshTokenService.RevokeAllForUserAsync(id);
            }

            return Ok(new GenericResponse { Success = true, Message = "Logged out" });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in Logout");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpPost("register")]
    public async Task<IActionResult> Register([FromBody] RegisterRequest request)
    {
        try
        {
            var success = await _authService.RegisterAsync(request.PhoneNumber, request.FullName, request.Password);

            if (!success)
            {
                return Ok(new GenericResponse { Success = false, Message = "User already exists or registration failed" });
            }

            return Ok(new GenericResponse { Success = true, Message = "Registration successful. Please verify OTP." });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in Register");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    private UserDto MapUserToDto(Models.User user)
    {
        return new UserDto
        {
            Id = user.Id,
            PhoneNumber = user.PhoneNumber,
            FullName = user.FullName,
            ProfilePictureUrl = _mediaUrlSigner.ToDownloadUrl(user.ProfilePictureUrl) ?? user.ProfilePictureUrl,
            Status = user.Status,
            IsPhoneVerified = user.IsPhoneVerified,
            CreatedAt = user.CreatedAt,
            LastSeenAt = user.LastSeenAt
        };
    }
}

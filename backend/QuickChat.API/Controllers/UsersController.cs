using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/[controller]")]
[Authorize]
public class UsersController : ControllerBase
{
    private readonly IUserService _userService;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ILogger<UsersController> _logger;

    public UsersController(IUserService userService, IMediaUrlSigner mediaUrlSigner, ILogger<UsersController> logger)
    {
        _userService = userService;
        _mediaUrlSigner = mediaUrlSigner;
        _logger = logger;
    }

    private Guid GetUserId()
    {
        var userIdClaim = User.FindFirst(ClaimTypes.NameIdentifier);
        return Guid.Parse(userIdClaim?.Value ?? Guid.Empty.ToString());
    }

    [HttpGet("me")]
    public async Task<IActionResult> GetMe()
    {
        var user = await _userService.GetUserByIdAsync(GetUserId());
        if (user == null)
            return Unauthorized(new GenericResponse { Success = false, Message = "Session invalid. Please sign in again." });
        return Ok(MapUserToDto(user));
    }

    [HttpGet("{userId}")]
    public async Task<IActionResult> GetUser(Guid userId)
    {
        try
        {
            var user = await _userService.GetUserByIdAsync(userId);
            if (user == null)
            {
                return NotFound(new GenericResponse { Success = false, Message = "User not found" });
            }

            var userDto = MapUserToDto(user);
            return Ok(userDto);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting user");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpGet("search")]
    public async Task<IActionResult> SearchUsers([FromQuery] string query)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(query))
            {
                return BadRequest(new GenericResponse { Success = false, Message = "Search query cannot be empty" });
            }

            var currentUserId = GetUserId();
            var users = await _userService.SearchUsersAsync(query, currentUserId);
            var userDtos = users.Select(MapUserToDto).ToList();

            return Ok(new SearchUsersResponse { Users = userDtos });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error searching users");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpPost("contacts")]
    public async Task<IActionResult> AddContact([FromBody] AddContactRequest request)
    {
        try
        {
            var userId = GetUserId();
            var success = await _userService.AddContactAsync(userId, request.ContactUserId);

            if (!success)
            {
                return Ok(new GenericResponse { Success = false, Message = "Contact already exists or error adding contact" });
            }

            return Ok(new GenericResponse { Success = true, Message = "Contact added successfully" });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error adding contact");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpGet("contacts")]
    public async Task<IActionResult> GetContacts()
    {
        try
        {
            var userId = GetUserId();
            var contacts = await _userService.GetContactsAsync(userId);
            var contactDtos = contacts.Select(c => new ContactDto
            {
                Id = c.Id,
                ContactUser = MapUserToDto(c.ContactUser),
                CreatedAt = c.CreatedAt
            }).ToList();

            return Ok(contactDtos);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting contacts");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpPut("profile")]
    public async Task<IActionResult> UpdateProfile([FromBody] UpdateProfileRequest request)
    {
        try
        {
            var userId = GetUserId();
            var success = await _userService.UpdateUserProfileAsync(userId, request.FullName, request.Status, request.ProfilePictureUrl);

            if (!success)
            {
                return Ok(new GenericResponse { Success = false, Message = "Error updating profile" });
            }

            return Ok(new GenericResponse { Success = true, Message = "Profile updated successfully" });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error updating profile");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpPost("last-seen")]
    public async Task<IActionResult> UpdateLastSeen()
    {
        try
        {
            var userId = GetUserId();
            var success = await _userService.UpdateLastSeenAsync(userId);

            if (!success)
            {
                return Ok(new GenericResponse { Success = false, Message = "Error updating last seen" });
            }

            return Ok(new GenericResponse { Success = true, Message = "Last seen updated" });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error updating last seen");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Internal server error" });
        }
    }

    [HttpPost("device-token")]
    public async Task<IActionResult> RegisterDeviceToken([FromBody] RegisterDeviceTokenRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.DeviceToken))
            return BadRequest(new GenericResponse { Success = false, Message = "DeviceToken required" });
        await _userService.RegisterDeviceTokenAsync(
            GetUserId(),
            request.DeviceToken.Trim(),
            string.IsNullOrWhiteSpace(request.ClientDeviceId) ? null : request.ClientDeviceId.Trim());
        return Ok(new GenericResponse { Success = true, Message = "Device token saved" });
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
            IsOnline = user.IsOnline,
            CreatedAt = user.CreatedAt,
            LastSeenAt = user.LastSeenAt
        };
    }
}

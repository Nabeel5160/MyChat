using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/keys")]
[Authorize]
public class KeysController : ControllerBase
{
    private readonly IKeysService _keysService;
    private readonly ILogger<KeysController> _logger;

    public KeysController(IKeysService keysService, ILogger<KeysController> logger)
    {
        _keysService = keysService;
        _logger = logger;
    }

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? Guid.Empty.ToString());

    /// <summary>Register or refresh this device's public identity + prekey bundle.</summary>
    [HttpPost("devices")]
    public async Task<IActionResult> RegisterDevice([FromBody] RegisterDeviceKeysRequest request)
    {
        try
        {
            var result = await _keysService.RegisterOrUpdateDeviceAsync(GetUserId(), request);
            return Ok(new
            {
                success = true,
                clientDeviceId = result.Device.ClientDeviceId,
                registrationId = result.Device.RegistrationId,
                isNewDevice = result.IsNewDevice,
                otherActiveDevices = result.OtherActiveDevices,
                warnReplaceIdentity = result.WarnReplaceIdentity,
                message = result.WarnReplaceIdentity
                    ? "This looks like a new or reset install. Old encrypted messages on other devices may not decrypt here. Confirm with a link code from your primary device."
                    : null
            });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Register device keys failed");
            return StatusCode(500, new GenericResponse { Success = false, Message = "Failed to register keys" });
        }
    }

    /// <summary>Top up one-time prekeys when the server stock is low.</summary>
    [HttpPost("devices/prekeys")]
    public async Task<IActionResult> UploadPreKeys([FromBody] UploadOneTimePreKeysRequest request)
    {
        try
        {
            await _keysService.UploadOneTimePreKeysAsync(GetUserId(), request);
            return Ok(new GenericResponse { Success = true, Message = "Prekeys uploaded" });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
    }

    /// <summary>List caller's devices and remaining OPK counts.</summary>
    [HttpGet("devices/me")]
    public async Task<IActionResult> GetMyDevices([FromQuery] string? clientDeviceId = null)
    {
        var devices = await _keysService.GetMyDevicesAsync(GetUserId(), clientDeviceId);
        return Ok(devices);
    }

    [HttpDelete("devices/{clientDeviceId}")]
    public async Task<IActionResult> RevokeDevice(string clientDeviceId, [FromQuery] string? currentClientDeviceId = null)
    {
        try
        {
            var ok = await _keysService.RevokeDeviceAsync(GetUserId(), clientDeviceId, currentClientDeviceId);
            return ok
                ? Ok(new GenericResponse { Success = true, Message = "Device revoked" })
                : NotFound(new GenericResponse { Success = false, Message = "Device not found" });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
    }

    [HttpPost("devices/link")]
    public async Task<IActionResult> CreateLink([FromBody] CreateDeviceLinkRequest request)
    {
        try
        {
            var link = await _keysService.CreateDeviceLinkAsync(GetUserId(), request.ClientDeviceId);
            return Ok(link);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
    }

    [HttpPost("devices/link/claim")]
    public async Task<IActionResult> ClaimLink([FromBody] ClaimDeviceLinkRequest request)
    {
        try
        {
            await _keysService.ClaimDeviceLinkAsync(GetUserId(), request.Code, request.ClientDeviceId);
            return Ok(new GenericResponse { Success = true, Message = "Device linked" });
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
    }

    [HttpPost("devices/push-token")]
    public async Task<IActionResult> SetPushToken([FromBody] RegisterDevicePushTokenRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.DeviceToken) || string.IsNullOrWhiteSpace(request.ClientDeviceId))
            return BadRequest(new GenericResponse { Success = false, Message = "DeviceToken and ClientDeviceId required" });
        try
        {
            await _keysService.SetDevicePushTokenAsync(GetUserId(), request.ClientDeviceId.Trim(), request.DeviceToken.Trim());
            return Ok(new GenericResponse { Success = true, Message = "Push token saved" });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
    }

    /// <summary>
    /// Fetch recipient prekey bundles for session establishment.
    /// By default consumes one OPK per device (Signal-style). Pass consumeOpk=false to list only.
    /// </summary>
    [HttpGet("users/{userId}/devices")]
    public async Task<IActionResult> GetUserDevices(Guid userId, [FromQuery] bool consumeOpk = true)
    {
        var bundles = await _keysService.GetUserDeviceBundlesAsync(userId, GetUserId(), consumeOpk);
        return Ok(bundles);
    }

    [HttpGet("users/{userId}/has-keys")]
    public async Task<IActionResult> UserHasKeys(Guid userId)
    {
        var has = await _keysService.UserHasActiveKeysAsync(userId);
        return Ok(new { userId, hasKeys = has });
    }
}

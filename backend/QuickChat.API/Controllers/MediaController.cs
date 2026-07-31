using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.StaticFiles;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/media")]
[RequestSizeLimit(LocalMediaService.MaxUploadBytes)]
public class MediaController : ControllerBase
{
    private readonly IMediaService _mediaService;
    private readonly IMediaStorage _storage;
    private readonly IMediaUrlSigner _signer;
    private static readonly FileExtensionContentTypeProvider ContentTypes = new();

    public MediaController(IMediaService mediaService, IMediaStorage storage, IMediaUrlSigner signer)
    {
        _mediaService = mediaService;
        _storage = storage;
        _signer = signer;
    }

    /// <summary>Authenticated upload — returns a time-limited signed download URL.</summary>
    [HttpPost("upload")]
    [Authorize]
    [Consumes("multipart/form-data")]
    public async Task<IActionResult> Upload([FromForm] IFormFile? file, CancellationToken ct)
    {
        if (file == null || file.Length == 0)
            return BadRequest(new GenericResponse { Success = false, Message = "File required" });
        try
        {
            var result = await _mediaService.SaveAsync(file, ct);
            return Ok(new MediaUploadResponse
            {
                Url = result.Url,
                FileName = result.FileName,
                MimeType = result.MimeType,
                SizeBytes = result.SizeBytes
            });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
    }

    /// <summary>
    /// Download via HMAC query signature (preferred for Image/AV) or Bearer JWT.
    /// Production does not serve world-readable /uploads static files.
    /// </summary>
    [HttpGet("{fileName}")]
    [AllowAnonymous]
    public async Task<IActionResult> Download(
        string fileName,
        [FromQuery] long? exp,
        [FromQuery] string? sig,
        CancellationToken ct)
    {
        fileName = Path.GetFileName(fileName);
        if (string.IsNullOrWhiteSpace(fileName))
            return BadRequest();

        var signedOk = exp.HasValue && _signer.TryValidate(fileName, exp.Value, sig);
        var authed = User?.Identity?.IsAuthenticated == true;
        if (!signedOk && !authed)
            return Unauthorized();

        Stream? stream;
        try
        {
            stream = await _storage.OpenReadAsync(fileName, ct);
        }
        catch (InvalidOperationException)
        {
            return BadRequest();
        }

        if (stream == null)
            return NotFound();

        if (!ContentTypes.TryGetContentType(fileName, out var contentType))
            contentType = fileName.EndsWith(".enc", StringComparison.OrdinalIgnoreCase)
                ? "application/octet-stream"
                : "application/octet-stream";

        return File(stream, contentType, enableRangeProcessing: true);
    }
}

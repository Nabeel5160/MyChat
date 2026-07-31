using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/status")]
[Authorize]
public class StatusController : ControllerBase
{
    private readonly IStatusService _statusService;

    public StatusController(IStatusService statusService)
    {
        _statusService = statusService;
    }

    private Guid GetUserId()
    {
        var userIdClaim = User.FindFirst(ClaimTypes.NameIdentifier);
        return Guid.Parse(userIdClaim?.Value ?? Guid.Empty.ToString());
    }

    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateStatusRequest request)
    {
        var dto = await _statusService.CreateAsync(GetUserId(), request);
        if (dto == null)
            return BadRequest(new GenericResponse
            {
                Success = false,
                Message = "Invalid image status (mediaUrl must be an uploaded image)"
            });
        return Ok(dto);
    }

    [HttpGet("feed")]
    public async Task<IActionResult> Feed()
    {
        var feed = await _statusService.GetFeedAsync(GetUserId());
        return Ok(feed);
    }

    [HttpGet("mine")]
    public async Task<IActionResult> Mine()
    {
        var list = await _statusService.GetMineAsync(GetUserId());
        return Ok(list);
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Delete(Guid id)
    {
        var ok = await _statusService.DeleteAsync(GetUserId(), id);
        if (!ok)
            return NotFound(new GenericResponse { Success = false, Message = "Status not found" });
        return Ok(new GenericResponse { Success = true, Message = "Deleted" });
    }
}

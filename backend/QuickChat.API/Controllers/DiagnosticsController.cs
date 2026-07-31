using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/diagnostics")]
[Authorize]
public class DiagnosticsController : ControllerBase
{
    private readonly IDiagnosticsService _diagnostics;

    public DiagnosticsController(IDiagnosticsService diagnostics)
    {
        _diagnostics = diagnostics;
    }

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? Guid.Empty.ToString());

    private string? GetUserName() =>
        User.FindFirst(ClaimTypes.Name)?.Value;

    /// <summary>Client batch upload of process/error logs.</summary>
    [HttpPost("events")]
    public async Task<IActionResult> Ingest([FromBody] DiagnosticEventsIngestRequest request, CancellationToken ct)
    {
        var events = request?.Events ?? new List<DiagnosticEventIngestItem>();
        if (events.Count == 0)
            return Ok(new { accepted = 0, rejected = 0 });

        if (events.Count > DiagnosticsService.MaxBatchSize)
            return BadRequest(new GenericResponse
            {
                Success = false,
                Message = $"Max {DiagnosticsService.MaxBatchSize} events per batch"
            });

        var (accepted, rejected) = await _diagnostics.IngestAsync(GetUserId(), GetUserName(), events, ct);
        return Ok(new { accepted, rejected });
    }
}

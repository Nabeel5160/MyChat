using Microsoft.AspNetCore.Mvc;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

/// <summary>
/// Moderation + diagnostics admin API. Protect with Admin:ApiKey header (X-Admin-Key).
/// </summary>
[ApiController]
[Route("api/admin")]
public class AdminController : ControllerBase
{
    private readonly ISafetyService _safety;
    private readonly IDiagnosticsService _diagnostics;
    private readonly IConfiguration _config;

    public AdminController(ISafetyService safety, IDiagnosticsService diagnostics, IConfiguration config)
    {
        _safety = safety;
        _diagnostics = diagnostics;
        _config = config;
    }

    private bool AuthorizeAdmin()
    {
        var expected = _config["Admin:ApiKey"];
        if (string.IsNullOrWhiteSpace(expected) || expected.Contains("CHANGE_ME", StringComparison.OrdinalIgnoreCase))
            return false;
        if (!Request.Headers.TryGetValue("X-Admin-Key", out var key))
            return false;
        return string.Equals(key.ToString(), expected, StringComparison.Ordinal);
    }

    [HttpGet("reports")]
    public async Task<IActionResult> Reports([FromQuery] int take = 50)
    {
        if (!AuthorizeAdmin())
            return Unauthorized(new GenericResponse { Success = false, Message = "Admin key required (X-Admin-Key)" });
        var rows = await _safety.ListRecentReportsAsync(take);
        return Ok(new { reports = rows });
    }

    [HttpPost("ban")]
    public async Task<IActionResult> Ban([FromBody] AdminBanRequest request)
    {
        if (!AuthorizeAdmin())
            return Unauthorized(new GenericResponse { Success = false, Message = "Admin key required (X-Admin-Key)" });
        var (ok, msg) = await _safety.SetBannedAsync(request.UserId, request.Banned);
        return Ok(new GenericResponse { Success = ok, Message = msg });
    }

    [HttpGet("diagnostics")]
    public async Task<IActionResult> Diagnostics(
        [FromQuery] string? module,
        [FromQuery] string? level,
        [FromQuery] Guid? userId,
        [FromQuery] string? q,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int skip = 0,
        [FromQuery] int take = 100,
        CancellationToken ct = default)
    {
        if (!AuthorizeAdmin())
            return Unauthorized(new GenericResponse { Success = false, Message = "Admin key required (X-Admin-Key)" });

        var (items, total) = await _diagnostics.QueryAsync(module, level, userId, q, from, to, skip, take, ct);
        return Ok(new { total, skip, take, items });
    }

    [HttpGet("diagnostics/summary")]
    public async Task<IActionResult> DiagnosticsSummary(
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        CancellationToken ct = default)
    {
        if (!AuthorizeAdmin())
            return Unauthorized(new GenericResponse { Success = false, Message = "Admin key required (X-Admin-Key)" });

        var summary = await _diagnostics.SummaryAsync(from, to, ct);
        return Ok(summary);
    }

    [HttpGet("diagnostics/{id:guid}")]
    public async Task<IActionResult> DiagnosticById(Guid id, CancellationToken ct = default)
    {
        if (!AuthorizeAdmin())
            return Unauthorized(new GenericResponse { Success = false, Message = "Admin key required (X-Admin-Key)" });

        var row = await _diagnostics.GetByIdAsync(id, ct);
        if (row == null)
            return NotFound(new GenericResponse { Success = false, Message = "Not found" });
        return Ok(row);
    }
}

public class AdminBanRequest
{
    public Guid UserId { get; set; }
    public bool Banned { get; set; } = true;
}

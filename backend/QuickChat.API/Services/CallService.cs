using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;
using QuickChat.API.DTOs;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public interface ICallService
{
    Task<(CallSession? Session, string? Error)> StartCallAsync(Guid callerId, StartCallRequest request);
    Task<(CallSession? Session, string? Error)> AcceptAsync(Guid callId, Guid userId);
    Task<(CallSession? Session, string? Error)> RejectAsync(Guid callId, Guid userId);
    Task<(CallSession? Session, string? Error)> CancelAsync(Guid callId, Guid userId);
    Task<(CallSession? Session, string? Error)> EndAsync(Guid callId, Guid userId, string? reason = null);
    Task<(CallSession? Session, string? Error)> MarkMissedAsync(Guid callId);
    Task<CallSession?> GetAsync(Guid callId);
    Task<bool> IsParticipantAsync(Guid callId, Guid userId);
    Task<List<CallSession>> GetHistoryAsync(Guid userId, int page = 1, int pageSize = 50);
    Task MissStaleRingingAsync(TimeSpan timeout);
}

public class CallService : ICallService
{
    private readonly QuickChatDbContext _context;
    private readonly ISafetyService _safety;
    private readonly IDiagnosticsWriter _diagnostics;
    private readonly ILogger<CallService> _logger;

    public CallService(
        QuickChatDbContext context,
        ISafetyService safety,
        IDiagnosticsWriter diagnostics,
        ILogger<CallService> logger)
    {
        _context = context;
        _safety = safety;
        _diagnostics = diagnostics;
        _logger = logger;
    }

    public async Task<(CallSession? Session, string? Error)> StartCallAsync(Guid callerId, StartCallRequest request)
    {
        if (callerId == request.CalleeId)
            return (null, "Cannot call yourself");

        if (await _safety.IsBlockedEitherWayAsync(callerId, request.CalleeId))
            return (null, "Cannot call this user");

        var callee = await _context.Users.FirstOrDefaultAsync(u => u.Id == request.CalleeId && u.DeletedAt == null);
        if (callee == null) return (null, "Callee not found");

        var busy = await _context.CallSessions.AnyAsync(c =>
            (c.CallerId == callerId || c.CalleeId == callerId || c.CallerId == request.CalleeId || c.CalleeId == request.CalleeId) &&
            (c.Status == CallStatus.Ringing || c.Status == CallStatus.Accepted));

        if (busy) return (null, "User is busy");

        var type = Enum.TryParse<CallType>(request.Type, true, out var ct) ? ct : CallType.Voice;

        var session = new CallSession
        {
            Id = Guid.NewGuid(),
            CallerId = callerId,
            CalleeId = request.CalleeId,
            ConversationId = request.ConversationId,
            Type = type,
            Status = CallStatus.Ringing,
            StartedAt = DateTime.UtcNow
        };

        _context.CallSessions.Add(session);
        await _context.SaveChangesAsync();

        await _diagnostics.WriteAsync(
            "call", "process", "call_started",
            userId: callerId,
            callId: session.Id,
            conversationId: session.ConversationId,
            detail: new { type = type.ToString(), calleeId = request.CalleeId });

        return (await GetAsync(session.Id), null);
    }

    public async Task<(CallSession? Session, string? Error)> AcceptAsync(Guid callId, Guid userId)
    {
        var session = await GetAsync(callId);
        if (session == null) return (null, "Call not found");
        if (session.CalleeId != userId) return (null, "Only callee can accept");
        if (session.Status != CallStatus.Ringing) return (null, "Call is not ringing");

        session.Status = CallStatus.Accepted;
        session.AnsweredAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
        return (await GetAsync(callId), null);
    }

    public async Task<(CallSession? Session, string? Error)> RejectAsync(Guid callId, Guid userId)
    {
        var session = await GetAsync(callId);
        if (session == null) return (null, "Call not found");
        if (session.CalleeId != userId) return (null, "Only callee can reject");
        if (session.Status != CallStatus.Ringing) return (null, "Call is not ringing");

        session.Status = CallStatus.Rejected;
        session.EndedAt = DateTime.UtcNow;
        session.EndReason = "rejected";
        await _context.SaveChangesAsync();
        return (await GetAsync(callId), null);
    }

    public async Task<(CallSession? Session, string? Error)> CancelAsync(Guid callId, Guid userId)
    {
        var session = await GetAsync(callId);
        if (session == null) return (null, "Call not found");
        if (session.CallerId != userId) return (null, "Only caller can cancel");
        if (session.Status != CallStatus.Ringing) return (null, "Call is not ringing");

        session.Status = CallStatus.Cancelled;
        session.EndedAt = DateTime.UtcNow;
        session.EndReason = "cancelled";
        await _context.SaveChangesAsync();
        return (await GetAsync(callId), null);
    }

    public async Task<(CallSession? Session, string? Error)> EndAsync(Guid callId, Guid userId, string? reason = null)
    {
        var session = await GetAsync(callId);
        if (session == null) return (null, "Call not found");
        if (session.CallerId != userId && session.CalleeId != userId)
            return (null, "Not a call participant");
        if (session.Status != CallStatus.Accepted && session.Status != CallStatus.Ringing)
            return (null, "Call already finished");

        if (session.Status == CallStatus.Ringing)
        {
            session.Status = session.CallerId == userId ? CallStatus.Cancelled : CallStatus.Rejected;
            session.EndReason = reason ?? session.Status.ToString().ToLowerInvariant();
        }
        else
        {
            session.Status = CallStatus.Ended;
            session.EndReason = reason ?? "ended";
        }

        session.EndedAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();

        var level = string.Equals(session.EndReason, "timeout", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(session.EndReason, "failed", StringComparison.OrdinalIgnoreCase)
            ? "error"
            : "process";
        await _diagnostics.WriteAsync(
            "call", level, "call_ended",
            userId: userId,
            callId: session.Id,
            conversationId: session.ConversationId,
            detail: new { status = session.Status.ToString(), reason = session.EndReason, type = session.Type.ToString() });

        return (await GetAsync(callId), null);
    }

    public async Task<(CallSession? Session, string? Error)> MarkMissedAsync(Guid callId)
    {
        var session = await GetAsync(callId);
        if (session == null) return (null, "Call not found");
        if (session.Status != CallStatus.Ringing) return (session, null);

        session.Status = CallStatus.Missed;
        session.EndedAt = DateTime.UtcNow;
        session.EndReason = "timeout";
        await _context.SaveChangesAsync();

        await _diagnostics.WriteAsync(
            "call", "error", "call_missed",
            userId: session.CallerId,
            callId: session.Id,
            conversationId: session.ConversationId,
            detail: new { reason = "timeout", type = session.Type.ToString() });

        return (await GetAsync(callId), null);
    }

    public Task<CallSession?> GetAsync(Guid callId) =>
        _context.CallSessions
            .Include(c => c.Caller)
            .Include(c => c.Callee)
            .FirstOrDefaultAsync(c => c.Id == callId);

    public async Task<bool> IsParticipantAsync(Guid callId, Guid userId)
    {
        return await _context.CallSessions.AnyAsync(c =>
            c.Id == callId && (c.CallerId == userId || c.CalleeId == userId));
    }

    public async Task<List<CallSession>> GetHistoryAsync(Guid userId, int page = 1, int pageSize = 50)
    {
        return await _context.CallSessions
            .Include(c => c.Caller)
            .Include(c => c.Callee)
            .Where(c => c.CallerId == userId || c.CalleeId == userId)
            .OrderByDescending(c => c.StartedAt)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync();
    }

    public async Task MissStaleRingingAsync(TimeSpan timeout)
    {
        var cutoff = DateTime.UtcNow - timeout;
        var stale = await _context.CallSessions
            .Where(c => c.Status == CallStatus.Ringing && c.StartedAt < cutoff)
            .ToListAsync();

        foreach (var call in stale)
        {
            call.Status = CallStatus.Missed;
            call.EndedAt = DateTime.UtcNow;
            call.EndReason = "timeout";
        }

        if (stale.Count > 0)
            await _context.SaveChangesAsync();
    }
}

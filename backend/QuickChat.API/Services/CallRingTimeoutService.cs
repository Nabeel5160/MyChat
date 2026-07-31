using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using QuickChat.API.Controllers;
using QuickChat.API.Data;
using QuickChat.API.Hubs;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

/// <summary>Marks ringing calls as Missed after ~45s and notifies both parties.</summary>
public class CallRingTimeoutWorker : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<CallRingTimeoutWorker> _logger;
    private static readonly TimeSpan RingTimeout = TimeSpan.FromSeconds(45);
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(5);

    public CallRingTimeoutWorker(IServiceScopeFactory scopeFactory, ILogger<CallRingTimeoutWorker> logger)
    {
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<QuickChatDbContext>();
                var hub = scope.ServiceProvider.GetRequiredService<IHubContext<ChatHub>>();
                var notifier = scope.ServiceProvider.GetRequiredService<ICallEventNotifier>();
                var mediaUrlSigner = scope.ServiceProvider.GetRequiredService<IMediaUrlSigner>();

                var cutoff = DateTime.UtcNow - RingTimeout;
                var stale = await db.CallSessions
                    .Include(c => c.Caller)
                    .Include(c => c.Callee)
                    .Where(c => c.Status == CallStatus.Ringing && c.StartedAt < cutoff)
                    .ToListAsync(stoppingToken);

                foreach (var call in stale)
                {
                    call.Status = CallStatus.Missed;
                    call.EndedAt = DateTime.UtcNow;
                    call.EndReason = "timeout";
                }

                if (stale.Count > 0)
                {
                    await db.SaveChangesAsync(stoppingToken);
                    foreach (var call in stale)
                    {
                        var forCaller = CallsController.MapCall(call, call.CallerId, mediaUrlSigner);
                        var forCallee = CallsController.MapCall(call, call.CalleeId, mediaUrlSigner);
                        await hub.Clients.Group($"user:{call.CallerId}").SendAsync("CallEnded", forCaller, stoppingToken);
                        await hub.Clients.Group($"user:{call.CalleeId}").SendAsync("CallEnded", forCallee, stoppingToken);
                        await notifier.NotifyCallSystemMessageAsync(call);
                        _logger.LogInformation("Call {CallId} marked missed (ring timeout)", call.Id);
                    }
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Call ring timeout sweep failed");
            }

            try
            {
                await Task.Delay(PollInterval, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }
}

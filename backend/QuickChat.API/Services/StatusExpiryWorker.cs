namespace QuickChat.API.Services;

/// <summary>Deletes expired status updates (and unreferenced media) so they disappear on all devices.</summary>
public class StatusExpiryWorker : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<StatusExpiryWorker> _logger;
    private static readonly TimeSpan PollInterval = TimeSpan.FromMinutes(2);

    public StatusExpiryWorker(IServiceScopeFactory scopeFactory, ILogger<StatusExpiryWorker> logger)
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
                var status = scope.ServiceProvider.GetRequiredService<IStatusService>();
                await status.CleanupExpiredAsync(stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Status expiry sweep failed");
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

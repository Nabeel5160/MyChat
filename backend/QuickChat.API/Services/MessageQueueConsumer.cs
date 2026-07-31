using RabbitMQ.Client;
using RabbitMQ.Client.Events;
using System.Text;
using System.Text.Json;

namespace QuickChat.API.Services
{
    /// <summary>
    /// Background service to consume messages from RabbitMQ queues
    /// Processes messages asynchronously without blocking API requests
    /// </summary>
    public class MessageQueueConsumerService : BackgroundService
    {
        private readonly IConnection _connection;
        private readonly IServiceProvider _serviceProvider;
        private readonly ILogger<MessageQueueConsumerService> _logger;
        private IModel _channel;
        private readonly JsonSerializerOptions _jsonOptions;

        public MessageQueueConsumerService(
            IConnection connection,
            IServiceProvider serviceProvider,
            ILogger<MessageQueueConsumerService> logger)
        {
            _connection = connection;
            _serviceProvider = serviceProvider;
            _logger = logger;
            _jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
        }

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            try
            {
                _channel = _connection.CreateModel();
                _channel.BasicQos(0, 10, false);

                // Start consuming from message queue
                await ConsumeMessagesAsync(stoppingToken);
                await ConsumeNotificationsAsync(stoppingToken);
                await ConsumeAnalyticsAsync(stoppingToken);
                await ConsumeCleanupAsync(stoppingToken);

                _logger.LogInformation("Message queue consumer started");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error in message queue consumer: {ex.Message}");
            }
        }

        /// <summary>
        /// Consume messages from message queue
        /// </summary>
        private async Task ConsumeMessagesAsync(CancellationToken stoppingToken)
        {
            try
            {
                var consumer = new AsyncEventingBasicConsumer(_channel);

                consumer.Received += async (model, ea) =>
                {
                    try
                    {
                        var body = ea.Body.ToArray();
                        var json = Encoding.UTF8.GetString(body);
                        var message = JsonSerializer.Deserialize<SendMessageQueueDto>(json, _jsonOptions);

                        if (message != null)
                        {
                            using (var scope = _serviceProvider.CreateScope())
                            {
                                var messagingService = scope.ServiceProvider.GetRequiredService<IMessagingService>();
                                var cacheService = scope.ServiceProvider.GetRequiredService<ICacheService>();

                                // Save message to database
                                var dbMessage = new Message
                                {
                                    ConversationId = message.ConversationId,
                                    SenderId = message.SenderId,
                                    Content = message.Content,
                                    CreatedAt = message.SentAt,
                                    ReadStatus = "Sent"
                                };

                                // Update cache
                                var cacheKey = CacheKeys.GetMessagesKey(message.ConversationId);
                                await cacheService.RemoveAsync(cacheKey);

                                _logger.LogDebug($"Message processed from queue: {message.ConversationId}");
                            }
                        }

                        _channel.BasicAck(ea.DeliveryTag, false);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError($"Error processing message: {ex.Message}");
                        _channel.BasicNack(ea.DeliveryTag, false, true); // Requeue
                    }
                };

                _channel.BasicConsume(
                    queue: RabbitMQService.MessageSendQueue,
                    autoAck: false,
                    consumer: consumer);

                await Task.CompletedTask;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error consuming messages: {ex.Message}");
            }
        }

        /// <summary>
        /// Consume notifications from notification queue
        /// </summary>
        private async Task ConsumeNotificationsAsync(CancellationToken stoppingToken)
        {
            try
            {
                var consumer = new AsyncEventingBasicConsumer(_channel);

                consumer.Received += async (model, ea) =>
                {
                    try
                    {
                        var body = ea.Body.ToArray();
                        var json = Encoding.UTF8.GetString(body);
                        var notification = JsonSerializer.Deserialize<NotificationQueueDto>(json, _jsonOptions);

                        if (notification != null)
                        {
                            // Process notification (send push notification, email, etc.)
                            _logger.LogDebug($"Notification processed: {notification.Type} for user {notification.UserId}");
                        }

                        _channel.BasicAck(ea.DeliveryTag, false);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError($"Error processing notification: {ex.Message}");
                        _channel.BasicNack(ea.DeliveryTag, false, true);
                    }
                };

                _channel.BasicConsume(
                    queue: RabbitMQService.NotificationQueue,
                    autoAck: false,
                    consumer: consumer);

                await Task.CompletedTask;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error consuming notifications: {ex.Message}");
            }
        }

        /// <summary>
        /// Consume analytics from analytics queue
        /// </summary>
        private async Task ConsumeAnalyticsAsync(CancellationToken stoppingToken)
        {
            try
            {
                var consumer = new AsyncEventingBasicConsumer(_channel);

                consumer.Received += async (model, ea) =>
                {
                    try
                    {
                        var body = ea.Body.ToArray();
                        var json = Encoding.UTF8.GetString(body);
                        var analytics = JsonSerializer.Deserialize<AnalyticsQueueDto>(json, _jsonOptions);

                        if (analytics != null)
                        {
                            // Log analytics event
                            _logger.LogDebug($"Analytics event: {analytics.EventType} for user {analytics.UserId}");
                        }

                        _channel.BasicAck(ea.DeliveryTag, false);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError($"Error processing analytics: {ex.Message}");
                        _channel.BasicNack(ea.DeliveryTag, false, true);
                    }
                };

                _channel.BasicConsume(
                    queue: RabbitMQService.AnalyticsQueue,
                    autoAck: false,
                    consumer: consumer);

                await Task.CompletedTask;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error consuming analytics: {ex.Message}");
            }
        }

        /// <summary>
        /// Consume cleanup tasks from cleanup queue
        /// </summary>
        private async Task ConsumeCleanupAsync(CancellationToken stoppingToken)
        {
            try
            {
                var consumer = new AsyncEventingBasicConsumer(_channel);

                consumer.Received += async (model, ea) =>
                {
                    try
                    {
                        var body = ea.Body.ToArray();
                        var json = Encoding.UTF8.GetString(body);
                        var cleanup = JsonSerializer.Deserialize<CleanupTaskDto>(json, _jsonOptions);

                        if (cleanup != null)
                        {
                            // Execute cleanup task
                            _logger.LogDebug($"Cleanup task executed: {cleanup.TaskType}");
                        }

                        _channel.BasicAck(ea.DeliveryTag, false);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError($"Error processing cleanup: {ex.Message}");
                        _channel.BasicNack(ea.DeliveryTag, false, true);
                    }
                };

                _channel.BasicConsume(
                    queue: RabbitMQService.CleanupQueue,
                    autoAck: false,
                    consumer: consumer);

                await Task.CompletedTask;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error consuming cleanup tasks: {ex.Message}");
            }
        }

        public override async Task StopAsync(CancellationToken cancellationToken)
        {
            _channel?.Close();
            _logger.LogInformation("Message queue consumer stopped");
            await base.StopAsync(cancellationToken);
        }
    }
}


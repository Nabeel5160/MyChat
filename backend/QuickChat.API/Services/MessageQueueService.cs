using RabbitMQ.Client;
using System.Text;
using System.Text.Json;

namespace QuickChat.API.Services
{
    /// <summary>
    /// Message queue service using RabbitMQ for async message processing
    /// Decouples message sending from database operations
    /// </summary>
    public interface IMessageQueueService
    {
        Task PublishMessageAsync<T>(string queue, T message) where T : class;
        Task PublishMessageAsync<T>(string exchange, string routingKey, T message) where T : class;
        Task<bool> IsConnectedAsync();
    }

    public class RabbitMQService : IMessageQueueService
    {
        private readonly IConnection _connection;
        private readonly ILogger<RabbitMQService> _logger;
        private readonly JsonSerializerOptions _jsonOptions;

        // Queue names
        public const string MessageSendQueue = "messages.send";
        public const string NotificationQueue = "notifications.send";
        public const string AnalyticsQueue = "analytics.log";
        public const string CleanupQueue = "cleanup.tasks";

        // Exchange names
        public const string MessageExchange = "messages";
        public const string NotificationExchange = "notifications";
        public const string AnalyticsExchange = "analytics";
        public const string CleanupExchange = "cleanup";

        public RabbitMQService(IConnection connection, ILogger<RabbitMQService> logger)
        {
            _connection = connection;
            _logger = logger;
            _jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };

            InitializeQueuesAndExchanges();
        }

        /// <summary>
        /// Initialize queues and exchanges
        /// </summary>
        private void InitializeQueuesAndExchanges()
        {
            try
            {
                using (var channel = _connection.CreateModel())
                {
                    // Declare exchanges
                    channel.ExchangeDeclare(MessageExchange, ExchangeType.Topic, durable: true);
                    channel.ExchangeDeclare(NotificationExchange, ExchangeType.Topic, durable: true);
                    channel.ExchangeDeclare(AnalyticsExchange, ExchangeType.Topic, durable: true);
                    channel.ExchangeDeclare(CleanupExchange, ExchangeType.Topic, durable: true);

                    // Declare queues
                    channel.QueueDeclare(MessageSendQueue, durable: true, exclusive: false, autoDelete: false);
                    channel.QueueDeclare(NotificationQueue, durable: true, exclusive: false, autoDelete: false);
                    channel.QueueDeclare(AnalyticsQueue, durable: true, exclusive: false, autoDelete: false);
                    channel.QueueDeclare(CleanupQueue, durable: true, exclusive: false, autoDelete: false);

                    // Bind queues to exchanges
                    channel.QueueBind(MessageSendQueue, MessageExchange, "messages.send.*");
                    channel.QueueBind(NotificationQueue, NotificationExchange, "notifications.*");
                    channel.QueueBind(AnalyticsQueue, AnalyticsExchange, "analytics.*");
                    channel.QueueBind(CleanupQueue, CleanupExchange, "cleanup.*");

                    // Set QoS
                    channel.BasicQos(0, 10, false);

                    _logger.LogInformation("RabbitMQ queues and exchanges initialized");
                }
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error initializing RabbitMQ: {ex.Message}");
            }
        }

        /// <summary>
        /// Publish message to queue
        /// </summary>
        public async Task PublishMessageAsync<T>(string queue, T message) where T : class
        {
            try
            {
                using (var channel = _connection.CreateModel())
                {
                    var json = JsonSerializer.Serialize(message, _jsonOptions);
                    var body = Encoding.UTF8.GetBytes(json);

                    var properties = channel.CreateBasicProperties();
                    properties.Persistent = true;
                    properties.ContentType = "application/json";
                    properties.DeliveryMode = 2; // Persistent

                    channel.BasicPublish("", queue, properties, body);
                    _logger.LogDebug($"Message published to queue: {queue}");
                }
                await Task.CompletedTask;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error publishing message to queue {queue}: {ex.Message}");
            }
        }

        /// <summary>
        /// Publish message to exchange with routing key
        /// </summary>
        public async Task PublishMessageAsync<T>(string exchange, string routingKey, T message) where T : class
        {
            try
            {
                using (var channel = _connection.CreateModel())
                {
                    var json = JsonSerializer.Serialize(message, _jsonOptions);
                    var body = Encoding.UTF8.GetBytes(json);

                    var properties = channel.CreateBasicProperties();
                    properties.Persistent = true;
                    properties.ContentType = "application/json";
                    properties.DeliveryMode = 2; // Persistent

                    channel.BasicPublish(exchange, routingKey, properties, body);
                    _logger.LogDebug($"Message published to exchange: {exchange}, routing key: {routingKey}");
                }
                await Task.CompletedTask;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error publishing message to exchange {exchange}: {ex.Message}");
            }
        }

        /// <summary>
        /// Check if RabbitMQ is connected
        /// </summary>
        public async Task<bool> IsConnectedAsync()
        {
            try
            {
                return _connection.IsOpen;
            }
            catch
            {
                return false;
            }
        }
    }

    /// <summary>
    /// Message queue DTOs
    /// </summary>
    public class SendMessageQueueDto
    {
        public int ConversationId { get; set; }
        public int SenderId { get; set; }
        public int RecipientId { get; set; }
        public string Content { get; set; }
        public DateTime SentAt { get; set; }
    }

    public class NotificationQueueDto
    {
        public int UserId { get; set; }
        public string Title { get; set; }
        public string Body { get; set; }
        public string Type { get; set; }
        public Dictionary<string, string>? Data { get; set; }
    }

    public class AnalyticsQueueDto
    {
        public int UserId { get; set; }
        public string EventType { get; set; }
        public Dictionary<string, object>? Properties { get; set; }
        public DateTime Timestamp { get; set; }
    }

    public class CleanupTaskDto
    {
        public string TaskType { get; set; }
        public Dictionary<string, object>? Parameters { get; set; }
        public DateTime ScheduledAt { get; set; }
    }
}


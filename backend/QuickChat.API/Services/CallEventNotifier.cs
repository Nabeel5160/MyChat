using Microsoft.AspNetCore.SignalR;
using QuickChat.API.DTOs;
using QuickChat.API.Hubs;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public interface ICallEventNotifier
{
    Task NotifyCallSystemMessageAsync(CallSession call);
}

/// <summary>Posts a lightweight system-style chat line for missed/ended calls.</summary>
public class CallEventNotifier : ICallEventNotifier
{
    private readonly IMessagingService _messaging;
    private readonly IHubContext<ChatHub> _hub;

    public CallEventNotifier(IMessagingService messaging, IHubContext<ChatHub> hub)
    {
        _messaging = messaging;
        _hub = hub;
    }

    public async Task NotifyCallSystemMessageAsync(CallSession call)
    {
        try
        {
            var conv = call.ConversationId.HasValue
                ? await _messaging.GetConversationAsync(call.ConversationId.Value)
                : await _messaging.GetOrCreateDirectConversationAsync(call.CallerId, call.CalleeId);

            if (conv == null) return;

            var kind = call.Type == CallType.Video ? "video" : "voice";
            var content = call.Status switch
            {
                CallStatus.Missed => $"Missed {kind} call",
                CallStatus.Rejected => $"Declined {kind} call",
                CallStatus.Cancelled => $"Cancelled {kind} call",
                CallStatus.Ended => call.AnsweredAt.HasValue
                    ? $"{char.ToUpper(kind[0])}{kind[1..]} call ended"
                    : $"Cancelled {kind} call",
                _ => $"{char.ToUpper(kind[0])}{kind[1..]} call"
            };

            var message = await _messaging.SendMessageAsync(conv.Id, call.CallerId, new SendMessageRequest
            {
                Content = content,
                ReceiverId = call.CalleeId,
                MediaType = "None",
                IsSystemMessage = true
            });

            // Broadcast minimal DTO shape used by mobile
            var dto = new
            {
                id = message.Id,
                conversationId = message.ConversationId,
                senderId = message.SenderId,
                receiverId = message.ReceiverId,
                content = message.Content,
                status = message.Status.ToString(),
                mediaType = "None",
                createdAt = message.CreatedAt
            };

            await _hub.Clients.Group(conv.Id.ToString()).SendAsync("ReceiveMessage", dto);
            await _hub.Clients.Group($"user:{call.CallerId}").SendAsync("ReceiveMessage", dto);
            await _hub.Clients.Group($"user:{call.CalleeId}").SendAsync("ReceiveMessage", dto);
        }
        catch
        {
            // Non-fatal — call lifecycle already saved
        }
    }
}

using Microsoft.EntityFrameworkCore;
using QuickChat.API.Models;

namespace QuickChat.API.Data;

public class QuickChatDbContext : DbContext
{
    public QuickChatDbContext(DbContextOptions<QuickChatDbContext> options) : base(options)
    {
    }

    public DbSet<User> Users { get; set; }
    public DbSet<Contact> Contacts { get; set; }
    public DbSet<Conversation> Conversations { get; set; }
    public DbSet<ConversationParticipant> ConversationParticipants { get; set; }
    public DbSet<Message> Messages { get; set; }
    public DbSet<OtpVerification> OtpVerifications { get; set; }
    public DbSet<CallSession> CallSessions { get; set; }
    public DbSet<Device> Devices { get; set; }
    public DbSet<OneTimePreKey> OneTimePreKeys { get; set; }
    public DbSet<DeviceLinkSession> DeviceLinkSessions { get; set; }
    public DbSet<StatusUpdate> StatusUpdates { get; set; }
    public DbSet<RefreshToken> RefreshTokens { get; set; }
    public DbSet<UserBlock> UserBlocks { get; set; }
    public DbSet<UserReport> UserReports { get; set; }
    public DbSet<DiagnosticEvent> DiagnosticEvents { get; set; }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<User>()
            .HasIndex(u => u.PhoneNumber)
            .IsUnique();

        modelBuilder.Entity<Contact>()
            .HasOne(c => c.User)
            .WithMany(u => u.Contacts)
            .HasForeignKey(c => c.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<Contact>()
            .HasOne(c => c.ContactUser)
            .WithMany()
            .HasForeignKey(c => c.ContactUserId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<Contact>()
            .HasIndex(c => new { c.UserId, c.ContactUserId })
            .IsUnique();

        modelBuilder.Entity<Conversation>()
            .HasOne(c => c.CreatedBy)
            .WithMany()
            .HasForeignKey(c => c.CreatedById)
            .OnDelete(DeleteBehavior.SetNull);

        modelBuilder.Entity<Conversation>()
            .HasOne(c => c.User1)
            .WithMany()
            .HasForeignKey(c => c.User1Id)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<Conversation>()
            .HasOne(c => c.User2)
            .WithMany()
            .HasForeignKey(c => c.User2Id)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<ConversationParticipant>()
            .HasOne(p => p.Conversation)
            .WithMany(c => c.Participants)
            .HasForeignKey(p => p.ConversationId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<ConversationParticipant>()
            .HasOne(p => p.User)
            .WithMany(u => u.ConversationMemberships)
            .HasForeignKey(p => p.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<ConversationParticipant>()
            .HasIndex(p => new { p.ConversationId, p.UserId })
            .IsUnique();

        modelBuilder.Entity<Message>()
            .HasOne(m => m.Conversation)
            .WithMany(c => c.Messages)
            .HasForeignKey(m => m.ConversationId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<Message>()
            .HasOne(m => m.Sender)
            .WithMany(u => u.SentMessages)
            .HasForeignKey(m => m.SenderId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<Message>()
            .HasOne(m => m.Receiver)
            .WithMany()
            .HasForeignKey(m => m.ReceiverId)
            .IsRequired(false)
            .OnDelete(DeleteBehavior.SetNull);

        modelBuilder.Entity<Message>()
            .HasOne(m => m.ReplyToMessage)
            .WithMany()
            .HasForeignKey(m => m.ReplyToMessageId)
            .IsRequired(false)
            .OnDelete(DeleteBehavior.SetNull);

        modelBuilder.Entity<OtpVerification>()
            .HasIndex(o => o.PhoneNumber);

        modelBuilder.Entity<CallSession>()
            .HasOne(c => c.Caller)
            .WithMany()
            .HasForeignKey(c => c.CallerId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<CallSession>()
            .HasOne(c => c.Callee)
            .WithMany()
            .HasForeignKey(c => c.CalleeId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<CallSession>()
            .HasOne(c => c.Conversation)
            .WithMany()
            .HasForeignKey(c => c.ConversationId)
            .OnDelete(DeleteBehavior.SetNull);

        modelBuilder.Entity<CallSession>()
            .HasIndex(c => new { c.CallerId, c.StartedAt });

        modelBuilder.Entity<CallSession>()
            .HasIndex(c => new { c.CalleeId, c.StartedAt });

        modelBuilder.Entity<Device>()
            .HasOne(d => d.User)
            .WithMany(u => u.Devices)
            .HasForeignKey(d => d.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<Device>()
            .HasIndex(d => new { d.UserId, d.ClientDeviceId })
            .IsUnique();

        modelBuilder.Entity<Device>()
            .HasIndex(d => d.UserId);

        modelBuilder.Entity<OneTimePreKey>()
            .HasOne(k => k.Device)
            .WithMany(d => d.OneTimePreKeys)
            .HasForeignKey(k => k.DeviceId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<OneTimePreKey>()
            .HasIndex(k => new { k.DeviceId, k.KeyId })
            .IsUnique();

        modelBuilder.Entity<OneTimePreKey>()
            .HasIndex(k => new { k.DeviceId, k.ConsumedAt });

        modelBuilder.Entity<DeviceLinkSession>()
            .HasOne(s => s.User)
            .WithMany()
            .HasForeignKey(s => s.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<DeviceLinkSession>()
            .HasIndex(s => s.Code);

        modelBuilder.Entity<DeviceLinkSession>()
            .HasIndex(s => new { s.UserId, s.Code });

        modelBuilder.Entity<StatusUpdate>()
            .HasOne(s => s.User)
            .WithMany()
            .HasForeignKey(s => s.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<StatusUpdate>()
            .HasIndex(s => new { s.UserId, s.ExpiresAt });

        modelBuilder.Entity<StatusUpdate>()
            .HasIndex(s => s.ExpiresAt);

        modelBuilder.Entity<RefreshToken>()
            .HasOne(t => t.User)
            .WithMany()
            .HasForeignKey(t => t.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<RefreshToken>()
            .HasIndex(t => t.TokenHash)
            .IsUnique();

        modelBuilder.Entity<RefreshToken>()
            .HasIndex(t => t.UserId);

        modelBuilder.Entity<UserBlock>()
            .HasIndex(b => new { b.BlockerId, b.BlockedUserId })
            .IsUnique();

        modelBuilder.Entity<UserBlock>()
            .HasOne(b => b.Blocker)
            .WithMany()
            .HasForeignKey(b => b.BlockerId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<UserBlock>()
            .HasOne(b => b.BlockedUser)
            .WithMany()
            .HasForeignKey(b => b.BlockedUserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<UserReport>()
            .HasIndex(r => new { r.ReporterId, r.CreatedAt });

        modelBuilder.Entity<UserReport>()
            .HasOne(r => r.Reporter)
            .WithMany()
            .HasForeignKey(r => r.ReporterId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<UserReport>()
            .HasOne(r => r.ReportedUser)
            .WithMany()
            .HasForeignKey(r => r.ReportedUserId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<DiagnosticEvent>()
            .HasIndex(e => new { e.Module, e.Ts });

        modelBuilder.Entity<DiagnosticEvent>()
            .HasIndex(e => new { e.Level, e.Ts });

        modelBuilder.Entity<DiagnosticEvent>()
            .HasIndex(e => new { e.UserId, e.Ts });
    }
}

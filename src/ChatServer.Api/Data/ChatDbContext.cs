using Microsoft.EntityFrameworkCore;

namespace ChatServer.Api.Data;

public class ChatDbContext(DbContextOptions<ChatDbContext> options) : DbContext(options)
{
    public DbSet<Tenant> Tenants => Set<Tenant>();
    public DbSet<ChatUser> Users => Set<ChatUser>();
    public DbSet<ContactRule> ContactRules => Set<ContactRule>();
    public DbSet<ChatGroup> Groups => Set<ChatGroup>();
    public DbSet<GroupMember> GroupMembers => Set<GroupMember>();
    public DbSet<Attachment> Attachments => Set<Attachment>();
    public DbSet<Device> Devices => Set<Device>();
    public DbSet<ConversationClear> ConversationClears => Set<ConversationClear>();
    public DbSet<SupportTicket> SupportTickets => Set<SupportTicket>();

    public const string SchemaName = "chat";

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.HasDefaultSchema(SchemaName);

        b.Entity<Tenant>(e =>
        {
            e.ToTable("Tenants");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.GroupsEnabled).HasDefaultValue(true);
            e.Property(x => x.AttachmentsEnabled).HasDefaultValue(true);
            e.Property(x => x.SupportName).HasMaxLength(100);
        });

        b.Entity<ChatUser>(e =>
        {
            e.ToTable("Users");
            e.HasKey(x => new { x.TenantId, x.UserId });
            e.HasIndex(x => x.JidLocal).IsUnique();
            e.Property(x => x.JidLocal).HasMaxLength(64);
            e.Property(x => x.DisplayName).HasMaxLength(200);
            e.Property(x => x.Role).HasMaxLength(50);
            e.Property(x => x.PhotoPath).HasMaxLength(1024);
            e.Property(x => x.BlockedReason).HasMaxLength(500);
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.NoAction);
        });

        b.Entity<ContactRule>(e =>
        {
            e.ToTable("ContactRules");
            e.HasKey(x => new { x.TenantId, x.UserId, x.ContactUserId });
            e.Property(x => x.Source).HasMaxLength(32).HasDefaultValue("admin");
            e.HasOne<ChatUser>().WithMany().HasForeignKey(x => new { x.TenantId, x.UserId }).OnDelete(DeleteBehavior.NoAction);
            e.HasOne<ChatUser>().WithMany().HasForeignKey(x => new { x.TenantId, x.ContactUserId }).OnDelete(DeleteBehavior.NoAction);
        });

        b.Entity<ChatGroup>(e =>
        {
            e.ToTable("Groups");
            e.HasKey(x => x.Id);
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.RoomName).HasMaxLength(64);
            e.Property(x => x.PhotoPath).HasMaxLength(1024);
            e.HasIndex(x => x.RoomName).IsUnique();
            e.HasIndex(x => new { x.TenantId, x.DeletedAt });
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.NoAction);
            e.HasMany(x => x.Members).WithOne(x => x.Group).HasForeignKey(x => x.GroupId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<GroupMember>(e =>
        {
            e.ToTable("GroupMembers");
            e.HasKey(x => new { x.GroupId, x.UserId });
            e.HasIndex(x => new { x.TenantId, x.UserId });
            e.HasOne<ChatUser>().WithMany().HasForeignKey(x => new { x.TenantId, x.UserId }).OnDelete(DeleteBehavior.NoAction);
        });

        b.Entity<Attachment>(e =>
        {
            e.ToTable("Attachments");
            e.HasKey(x => x.Id);
            e.Property(x => x.Path).HasMaxLength(400);
            e.Property(x => x.ConversationType).HasMaxLength(16);
            e.Property(x => x.ConversationId).HasMaxLength(64);
            e.Property(x => x.LastError).HasMaxLength(500);
            e.HasIndex(x => x.Path);
            e.HasIndex(x => new { x.TenantId, x.CreatedAt });
            e.HasIndex(x => new { x.ExpiredAt, x.DeletedAt });
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.NoAction);
        });

        b.Entity<SupportTicket>(e =>
        {
            e.ToTable("SupportTickets");
            e.HasKey(x => x.Id);
            e.Property(x => x.OpenedByName).HasMaxLength(100);
            e.Property(x => x.AssigneeName).HasMaxLength(100);
            e.Property(x => x.ClosedByName).HasMaxLength(100);
            e.Property(x => x.Operators).HasMaxLength(400);
            e.Property(x => x.RatingComment).HasMaxLength(500);
            e.HasIndex(x => new { x.TenantId, x.UserId, x.ClosedAt });
            e.HasIndex(x => x.OpenedAt);
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.NoAction);
        });

        b.Entity<ConversationClear>(e =>
        {
            e.ToTable("ConversationClears");
            e.HasKey(x => new { x.TenantId, x.UserId, x.ConversationType, x.ConversationId });
            e.Property(x => x.ConversationType).HasMaxLength(16);
            e.Property(x => x.ConversationId).HasMaxLength(64);
            e.HasOne<ChatUser>().WithMany().HasForeignKey(x => new { x.TenantId, x.UserId }).OnDelete(DeleteBehavior.NoAction);
        });

        b.Entity<Device>(e =>
        {
            e.ToTable("Devices");
            e.HasKey(x => x.Id);
            e.Property(x => x.Platform).HasMaxLength(16);
            e.Property(x => x.FcmToken).HasMaxLength(512);
            e.Property(x => x.PushNode).HasMaxLength(64);
            e.Property(x => x.PushSecret).HasMaxLength(64);
            e.HasIndex(x => x.FcmToken).IsUnique();
            e.HasIndex(x => x.PushNode).IsUnique();
            e.HasIndex(x => new { x.TenantId, x.UserId });
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.NoAction);
        });
    }
}

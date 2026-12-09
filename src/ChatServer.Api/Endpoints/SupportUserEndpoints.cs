using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

/// <summary>
/// Mobil: destek konuşması kapanınca sorulan memnuniyet anketi (1-5 yıldız + "sorununuz çözüldü mü?").
/// Sinyal kaçsa da uygulama açılışta bekleyen anketi buradan sorar.
/// </summary>
public static class SupportUserEndpoints
{
    /// <summary>Bu süreden eski kapanışlar için anket sorulmaz.</summary>
    private static readonly TimeSpan AskWithin = TimeSpan.FromDays(7);
    private const int MaxComment = 500;

    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/chat/support").RequireAuthorization().RequireRateLimiting("chat");
        g.MapGet("/rating", Pending);
        g.MapPost("/rating", Rate);
    }

    private static async Task<IResult> Pending(
        HttpContext http, CallerResolver caller, ChatDbContext db, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        // Yalnız en son kapanan konuşma sorulur; daha eski cevapsızlar düşer.
        var since = DateTime.UtcNow - AskWithin;
        var t = await db.SupportTickets.AsNoTracking()
            .Where(x => x.TenantId == me.TenantId && x.UserId == me.UserId && x.ClosedAt != null)
            .OrderByDescending(x => x.ClosedAt)
            .FirstOrDefaultAsync(ct);
        if (t is null || t.ClosedAt < since || !t.RatingRequested || t.RatedAt is not null || t.RatingSkippedAt is not null)
            return Results.NoContent();
        return Results.Ok(new SupportRatingPendingDto(t.Id, TenantRules.SupportName(c.Tenant!, chat.Value), DateTime.SpecifyKind(t.ClosedAt!.Value, DateTimeKind.Utc)));
    }

    private static async Task<IResult> Rate(
        SupportRatingRequest req, HttpContext http, CallerResolver caller, ChatDbContext db, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        var t = await db.SupportTickets.FirstOrDefaultAsync(x => x.Id == req.TicketId && x.TenantId == me.TenantId && x.UserId == me.UserId, ct);
        if (t is null || t.ClosedAt is null || !t.RatingRequested) return Results.NotFound(new { error = "ticket_not_found" });
        if (t.RatedAt is not null || t.RatingSkippedAt is not null)
            return Results.Json(new { error = "already_answered" }, statusCode: StatusCodes.Status409Conflict);

        if (req.Skip)
        {
            t.RatingSkippedAt = DateTime.UtcNow;
        }
        else
        {
            if (req.Stars is not (>= 1 and <= 5)) return Results.BadRequest(new { error = "invalid_stars" });
            if (req.Resolved is null) return Results.BadRequest(new { error = "invalid_resolved" });
            var comment = req.Comment?.Trim();
            if (comment is { Length: > MaxComment }) return Results.BadRequest(new { error = "comment_too_long", max = MaxComment });
            t.Rating = (byte)req.Stars.Value;
            t.Resolved = req.Resolved;
            t.RatingComment = string.IsNullOrEmpty(comment) ? null : comment;
            t.RatedAt = DateTime.UtcNow;
        }
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { ok = true });
    }
}

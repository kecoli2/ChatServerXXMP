using System.Text;
using ChatServer.Api;
using ChatServer.Api.Data;
using ChatServer.Api.Endpoints;
using ChatServer.Api.Services;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

var builder = WebApplication.CreateBuilder(args);

builder.Services.Configure<ChatOptions>(builder.Configuration.GetSection("Chat"));
builder.Services.Configure<EjabberdOptions>(builder.Configuration.GetSection("Ejabberd"));
builder.Services.Configure<RepzoneAuthOptions>(builder.Configuration.GetSection("RepzoneAuth"));
builder.Services.Configure<AdminOptions>(builder.Configuration.GetSection("Admin"));

builder.Services.AddDbContext<ChatDbContext>(o =>
    o.UseSqlServer(builder.Configuration.GetConnectionString("ChatApi"),
        sql => sql.MigrationsHistoryTable("__EFMigrationsHistory", ChatDbContext.SchemaName)));

builder.Services.AddHttpClient<EjabberdClient>((sp, c) =>
{
    var o = sp.GetRequiredService<IOptions<EjabberdOptions>>().Value;
    c.BaseAddress = new Uri(o.ApiBaseUrl.TrimEnd('/') + "/");
    c.Timeout = TimeSpan.FromSeconds(15);
});
builder.Services.AddSingleton<XmppTokenService>();
builder.Services.AddScoped<CallerResolver>();
builder.Services.Configure<RetentionOptions>(builder.Configuration.GetSection("Retention"));
builder.Services.AddSingleton<ICdnClient, NotConfiguredCdnClient>();
builder.Services.AddScoped<RetentionRunner>();
builder.Services.AddHostedService<RetentionBackgroundService>();
builder.Services.Configure<PushOptions>(builder.Configuration.GetSection("Push"));
builder.Services.AddHttpClient();
builder.Services.AddSingleton<FcmPushSender>();
builder.Services.AddSingleton<IPushSender>(sp => sp.GetRequiredService<FcmPushSender>());
builder.Services.AddSingleton<PushDispatcher>();
builder.Services.AddHostedService<XmppPushComponent>();

var auth = builder.Configuration.GetSection("RepzoneAuth").Get<RepzoneAuthOptions>() ?? new RepzoneAuthOptions();
if (string.IsNullOrWhiteSpace(auth.Authority) && string.IsNullOrWhiteSpace(auth.SigningKey))
    throw new InvalidOperationException("RepzoneAuth requires either Authority or SigningKey");

builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(o =>
{
    o.MapInboundClaims = false;
    if (!string.IsNullOrWhiteSpace(auth.Authority)) o.Authority = auth.Authority;
    o.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuer = !string.IsNullOrWhiteSpace(auth.Issuer) || !string.IsNullOrWhiteSpace(auth.Authority),
        ValidIssuer = auth.Issuer,
        ValidateAudience = !string.IsNullOrWhiteSpace(auth.Audience),
        ValidAudience = auth.Audience,
        ValidateLifetime = true,
        ClockSkew = TimeSpan.FromMinutes(1),
        ValidateIssuerSigningKey = true,
        IssuerSigningKey = string.IsNullOrWhiteSpace(auth.SigningKey)
            ? null
            : new SymmetricSecurityKey(Encoding.UTF8.GetBytes(auth.SigningKey))
    };
});
builder.Services.AddAuthorization();

var app = builder.Build();

if (builder.Configuration.GetValue<bool>("Database:AutoMigrate"))
{
    using var scope = app.Services.CreateScope();
    scope.ServiceProvider.GetRequiredService<ChatDbContext>().Database.Migrate();
}

app.Use(async (ctx, next) =>
{
    try
    {
        await next();
    }
    catch (EjabberdException ex)
    {
        app.Logger.LogError(ex, "chat server error");
        if (!ctx.Response.HasStarted)
        {
            ctx.Response.StatusCode = StatusCodes.Status502BadGateway;
            await ctx.Response.WriteAsJsonAsync(new { error = "chat_server_unavailable" });
        }
    }
});

app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
ChatEndpoints.Map(app);
GroupEndpoints.Map(app);
DeviceEndpoints.Map(app);
AdminEndpoints.Map(app);

app.Run();

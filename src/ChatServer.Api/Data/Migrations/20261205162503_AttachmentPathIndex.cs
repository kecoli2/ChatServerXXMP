using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ChatServer.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class AttachmentPathIndex : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<string>(
                name: "Path",
                schema: "chat",
                table: "Attachments",
                type: "nvarchar(400)",
                maxLength: 400,
                nullable: false,
                oldClrType: typeof(string),
                oldType: "nvarchar(1024)",
                oldMaxLength: 1024);

            migrationBuilder.CreateIndex(
                name: "IX_Attachments_Path",
                schema: "chat",
                table: "Attachments",
                column: "Path");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Attachments_Path",
                schema: "chat",
                table: "Attachments");

            migrationBuilder.AlterColumn<string>(
                name: "Path",
                schema: "chat",
                table: "Attachments",
                type: "nvarchar(1024)",
                maxLength: 1024,
                nullable: false,
                oldClrType: typeof(string),
                oldType: "nvarchar(400)",
                oldMaxLength: 400);
        }
    }
}

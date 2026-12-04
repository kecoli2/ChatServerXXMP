using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ChatServer.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class GroupPhoto : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "PhotoPath",
                schema: "chat",
                table: "Groups",
                type: "nvarchar(1024)",
                maxLength: 1024,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "PhotoPath",
                schema: "chat",
                table: "Groups");
        }
    }
}

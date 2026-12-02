using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ChatServer.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class ContactRuleSourceLength : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<string>(
                name: "Source",
                schema: "chat",
                table: "ContactRules",
                type: "nvarchar(32)",
                maxLength: 32,
                nullable: false,
                defaultValue: "admin",
                oldClrType: typeof(string),
                oldType: "nvarchar(16)",
                oldMaxLength: 16,
                oldDefaultValue: "admin");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<string>(
                name: "Source",
                schema: "chat",
                table: "ContactRules",
                type: "nvarchar(16)",
                maxLength: 16,
                nullable: false,
                defaultValue: "admin",
                oldClrType: typeof(string),
                oldType: "nvarchar(32)",
                oldMaxLength: 32,
                oldDefaultValue: "admin");
        }
    }
}

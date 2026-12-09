using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ChatServer.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class TenantSettingsAndBlock : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "BlockedAt",
                schema: "chat",
                table: "Users",
                type: "datetime2",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "BlockedReason",
                schema: "chat",
                table: "Users",
                type: "nvarchar(500)",
                maxLength: 500,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "AttachmentsEnabled",
                schema: "chat",
                table: "Tenants",
                type: "bit",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<bool>(
                name: "GroupsEnabled",
                schema: "chat",
                table: "Tenants",
                type: "bit",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<int>(
                name: "MaxAttachmentMb",
                schema: "chat",
                table: "Tenants",
                type: "int",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "MaxGroupMembers",
                schema: "chat",
                table: "Tenants",
                type: "int",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "BlockedAt",
                schema: "chat",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "BlockedReason",
                schema: "chat",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "AttachmentsEnabled",
                schema: "chat",
                table: "Tenants");

            migrationBuilder.DropColumn(
                name: "GroupsEnabled",
                schema: "chat",
                table: "Tenants");

            migrationBuilder.DropColumn(
                name: "MaxAttachmentMb",
                schema: "chat",
                table: "Tenants");

            migrationBuilder.DropColumn(
                name: "MaxGroupMembers",
                schema: "chat",
                table: "Tenants");
        }
    }
}

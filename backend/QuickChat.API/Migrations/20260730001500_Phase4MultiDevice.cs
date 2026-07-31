using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QuickChat.API.Data;

#nullable disable

namespace QuickChat.API.Migrations;

[DbContext(typeof(QuickChatDbContext))]
[Migration("20260730001500_Phase4MultiDevice")]
public partial class Phase4MultiDevice : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "PushToken",
            table: "Devices",
            type: "TEXT",
            maxLength: 512,
            nullable: true);

        migrationBuilder.AddColumn<DateTime>(
            name: "LinkedAt",
            table: "Devices",
            type: "TEXT",
            nullable: true);

        migrationBuilder.CreateTable(
            name: "DeviceLinkSessions",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "TEXT", nullable: false),
                UserId = table.Column<Guid>(type: "TEXT", nullable: false),
                Code = table.Column<string>(type: "TEXT", maxLength: 12, nullable: false),
                CreatedByClientDeviceId = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                CreatedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                ExpiresAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                UsedAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                ClaimedClientDeviceId = table.Column<string>(type: "TEXT", maxLength: 64, nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_DeviceLinkSessions", x => x.Id);
                table.ForeignKey(
                    name: "FK_DeviceLinkSessions_Users_UserId",
                    column: x => x.UserId,
                    principalTable: "Users",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(
            name: "IX_DeviceLinkSessions_Code",
            table: "DeviceLinkSessions",
            column: "Code");

        migrationBuilder.CreateIndex(
            name: "IX_DeviceLinkSessions_UserId_Code",
            table: "DeviceLinkSessions",
            columns: new[] { "UserId", "Code" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(name: "DeviceLinkSessions");
        migrationBuilder.DropColumn(name: "PushToken", table: "Devices");
        migrationBuilder.DropColumn(name: "LinkedAt", table: "Devices");
    }
}

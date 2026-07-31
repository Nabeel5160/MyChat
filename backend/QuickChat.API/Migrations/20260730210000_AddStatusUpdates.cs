using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QuickChat.API.Data;

#nullable disable

namespace QuickChat.API.Migrations;

/// <summary>
/// Status updates (was previously applied via raw SQL EnsureStatusSchemaAsync for local SQLite).
/// </summary>
[DbContext(typeof(QuickChatDbContext))]
[Migration("20260730210000_AddStatusUpdates")]
public partial class AddStatusUpdates : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql(
            """
            CREATE TABLE IF NOT EXISTS "StatusUpdates" (
                "Id" TEXT NOT NULL CONSTRAINT "PK_StatusUpdates" PRIMARY KEY,
                "UserId" TEXT NOT NULL,
                "MediaUrl" TEXT NOT NULL,
                "MimeType" TEXT NULL,
                "Caption" TEXT NULL,
                "CreatedAt" TEXT NOT NULL,
                "ExpiresAt" TEXT NOT NULL,
                CONSTRAINT "FK_StatusUpdates_Users_UserId" FOREIGN KEY ("UserId") REFERENCES "Users" ("Id") ON DELETE CASCADE
            );
            """);

        migrationBuilder.Sql(
            """CREATE INDEX IF NOT EXISTS "IX_StatusUpdates_ExpiresAt" ON "StatusUpdates" ("ExpiresAt");""");
        migrationBuilder.Sql(
            """CREATE INDEX IF NOT EXISTS "IX_StatusUpdates_UserId_ExpiresAt" ON "StatusUpdates" ("UserId", "ExpiresAt");""");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(name: "StatusUpdates");
    }
}

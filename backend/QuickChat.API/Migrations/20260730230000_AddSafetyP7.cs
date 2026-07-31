using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QuickChat.API.Data;

#nullable disable

namespace QuickChat.API.Migrations;

[DbContext(typeof(QuickChatDbContext))]
[Migration("20260730230000_AddSafetyP7")]
public partial class AddSafetyP7 : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        // DeletedAt column applied via EnsureSafetySchemaAsync (idempotent ALTER).
        migrationBuilder.Sql(
            """
            CREATE TABLE IF NOT EXISTS "UserBlocks" (
                "Id" TEXT NOT NULL CONSTRAINT "PK_UserBlocks" PRIMARY KEY,
                "BlockerId" TEXT NOT NULL,
                "BlockedUserId" TEXT NOT NULL,
                "CreatedAt" TEXT NOT NULL,
                CONSTRAINT "FK_UserBlocks_Users_BlockerId" FOREIGN KEY ("BlockerId") REFERENCES "Users" ("Id") ON DELETE CASCADE,
                CONSTRAINT "FK_UserBlocks_Users_BlockedUserId" FOREIGN KEY ("BlockedUserId") REFERENCES "Users" ("Id") ON DELETE CASCADE
            );
            """);
        migrationBuilder.Sql(
            """CREATE UNIQUE INDEX IF NOT EXISTS "IX_UserBlocks_BlockerId_BlockedUserId" ON "UserBlocks" ("BlockerId", "BlockedUserId");""");
        migrationBuilder.Sql(
            """CREATE INDEX IF NOT EXISTS "IX_UserBlocks_BlockedUserId" ON "UserBlocks" ("BlockedUserId");""");

        migrationBuilder.Sql(
            """
            CREATE TABLE IF NOT EXISTS "UserReports" (
                "Id" TEXT NOT NULL CONSTRAINT "PK_UserReports" PRIMARY KEY,
                "ReporterId" TEXT NOT NULL,
                "ReportedUserId" TEXT NOT NULL,
                "MessageId" TEXT NULL,
                "Reason" TEXT NOT NULL,
                "Details" TEXT NULL,
                "CreatedAt" TEXT NOT NULL,
                CONSTRAINT "FK_UserReports_Users_ReporterId" FOREIGN KEY ("ReporterId") REFERENCES "Users" ("Id") ON DELETE CASCADE,
                CONSTRAINT "FK_UserReports_Users_ReportedUserId" FOREIGN KEY ("ReportedUserId") REFERENCES "Users" ("Id") ON DELETE CASCADE
            );
            """);
        migrationBuilder.Sql(
            """CREATE INDEX IF NOT EXISTS "IX_UserReports_ReporterId_CreatedAt" ON "UserReports" ("ReporterId", "CreatedAt");""");
        migrationBuilder.Sql(
            """CREATE INDEX IF NOT EXISTS "IX_UserReports_ReportedUserId" ON "UserReports" ("ReportedUserId");""");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(name: "UserReports");
        migrationBuilder.DropTable(name: "UserBlocks");
    }
}

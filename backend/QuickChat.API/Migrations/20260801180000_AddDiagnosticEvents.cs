using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QuickChat.API.Data;

#nullable disable

namespace QuickChat.API.Migrations;

[DbContext(typeof(QuickChatDbContext))]
[Migration("20260801180000_AddDiagnosticEvents")]
public partial class AddDiagnosticEvents : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql(
            """
            CREATE TABLE IF NOT EXISTS "DiagnosticEvents" (
                "Id" TEXT NOT NULL CONSTRAINT "PK_DiagnosticEvents" PRIMARY KEY,
                "Ts" TEXT NOT NULL,
                "Module" TEXT NOT NULL,
                "Level" TEXT NOT NULL,
                "Event" TEXT NOT NULL,
                "Source" TEXT NOT NULL,
                "UserId" TEXT NULL,
                "UserName" TEXT NULL,
                "DeviceId" TEXT NULL,
                "ConversationId" TEXT NULL,
                "CallId" TEXT NULL,
                "CorrelationId" TEXT NULL,
                "DetailJson" TEXT NULL
            );
            """);
        migrationBuilder.Sql(
            """CREATE INDEX IF NOT EXISTS "IX_DiagnosticEvents_Module_Ts" ON "DiagnosticEvents" ("Module", "Ts");""");
        migrationBuilder.Sql(
            """CREATE INDEX IF NOT EXISTS "IX_DiagnosticEvents_Level_Ts" ON "DiagnosticEvents" ("Level", "Ts");""");
        migrationBuilder.Sql(
            """CREATE INDEX IF NOT EXISTS "IX_DiagnosticEvents_UserId_Ts" ON "DiagnosticEvents" ("UserId", "Ts");""");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(name: "DiagnosticEvents");
    }
}

FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src

# Copy project file
COPY ["QuickChat.API/QuickChat.API.csproj", "QuickChat.API/"]

# Restore dependencies
RUN dotnet restore "QuickChat.API/QuickChat.API.csproj"

# Copy source code
COPY . .

# Build application
RUN dotnet build "QuickChat.API/QuickChat.API.csproj" -c Release -o /app/build

# Publish application
FROM build AS publish
RUN dotnet publish "QuickChat.API/QuickChat.API.csproj" -c Release -o /app/publish /p:UseAppHost=false

# Runtime image
FROM mcr.microsoft.com/dotnet/aspnet:8.0
WORKDIR /app
COPY --from=publish /app/publish .

EXPOSE 80
ENV ASPNETCORE_URLS=http://+:80
ENTRYPOINT ["dotnet", "QuickChat.API.dll"]

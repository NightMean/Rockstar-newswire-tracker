<!-- OPTION 1: Logo Above Text (Centered) -->
<div align="center">
  <img src="images/Github_Logo.png" width="165" alt="Rockstar Newswire Tracker Logo" />
  <h1>Rockstar Newswire Tracker</h1>
</div>


A lightweight, customizable, powerful tool to track the latest [Rockstar Games Newswire](https://www.rockstargames.com/newswire) updates. Automatically post news to your Discord server via Webhooks or serve a local RSS feed.

## Features
- **Discord Integration**: Seamlessly post new articles to your Discord channel.
- **Customizable Bot**: Configure the Discord bot's name, avatar, and date format.
- **RSS Feed**: Generates strictly typed RSS 2.0 feeds (`feed.xml`). Supports **Merged** (all genres in one feed) or **Separate** (one feed per genre) modes.
- **Multiple Categories**: specialized tracking for specific games like **GTA VI**, **Red Dead Online**, or general **Rockstar Announcements**.
- **Auto-Refresh**: Automatically polls for new content every 2 hours (configurable).


## Installation & Usage

### 1. Configuration
The application is configured via `config/config.yaml`.
1. Clone this repository, or for Docker only, create a `config` folder and download the [default `config.yaml`](https://raw.githubusercontent.com/NightMean/Rockstar-newswire-tracker/master/config/config.yaml) into it.
2. Enable or disable features (`enableDiscord`, `enableRSS`, `mergeFeeds`).
3. Set your **Discord Webhook URL** (if using Discord integration).
4. Set the **Refresh Interval** in minutes (default is 120 minutes = 2 hours).
5. Uncomment the **genres** (news categories) you want to track. By default, only `latest` is enabled.

### 2. Running with Docker (Recommended)
The image supports `amd64` (x86-64) hosts only.

1. Save this as `docker-compose.yml` next to the `config` folder:

```yaml
services:
  rockstar-newswire-tracker:
    image: nightmean/rockstar-newswire:2.1.4
    container_name: rockstar-newswire-tracker
    restart: unless-stopped
    ports:
      - "3000:3000"
    volumes:
      # Mount config folder containing config.yaml and newswire_articles.json
      - ./config:/usr/src/app/config
    environment:
      - PUPPETEER_SKIP_DOWNLOAD=true
      - PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable
      - TZ=Europe/Bratislava # Change to your timezone, or use ${TZ} from the host
      # Optional: Override the webhook URL from config.yaml.
      # If not set here, it uses the value from ./config/config.yaml
      # - DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

2. On Linux, let the container user (UID 1000) write to the config folder. Otherwise the tracker cannot remember sent articles and posts them again after every restart. This also applies when you update from version 2.0.x:

```bash
sudo chown -R 1000:1000 ./config
```

3. Run the container:

```bash
docker compose up -d
```

  - **Merged Mode (Default)**: `http://<your-docker-host>:3000/feed.xml`
  - **Separate Mode**: `http://<your-docker-host>:3000/feed-[genre].xml` (e.g., `http://<your-docker-host>:3000/feed-gta-online.xml`)
- Configuration (`config.yaml`) and data (`newswire_articles.json`) are mounted as volumes, so you can edit config or check data without entering the container.

### 3. Running Locally (Node.js)
Ensure you have [Node.js](https://nodejs.org/) 22.12 or newer installed.

```bash
# Install dependencies
npm install

# Start the application
npm start

# Run tests
npm test
```

## Configuration file (`config.yaml`)
```yaml
enableDiscord: true
enableRSS: true
mergeFeeds: true # true = one feed.xml; false = feed-genre.xml

# Discord Settings
webhookUrl: "YOUR_WEBHOOK_URL_HERE"
discordProfileName: "Rockstar Newswire Tracker"
# discordAvatarUrl: "https://example.com/avatar.png" # Optional, replaces the default avatar
dateFormat: "DD/MM/YYYY"

checkLimit: 5 # Check latest 5 articles per refresh
refreshInterval: 120 # Minutes (maximum 35791, about 24 days)
genres:
  - latest
  # - gta_online
```

## Supported News Types (Genres)
See `config.yaml` for the full list of supported genres. You can uncomment any genre in the file to enable tracking for it.

- `latest`
- `announcements`
- `grand_theft_auto_vi`
- `gta_online`
- `red_dead_online`
- ... and many others.

## Discord notification
![Discord notification demo](images/demo_discord.png)

## RSS feed (from FreshRSS)
![RSS feed demo](images/demo_rss.png)

## API Reference
For developers who want to integrate the newswire into their own applications:

```javascript
const { NewswirePoller } = require('./src/poller');
const { DiscordNotifier } = require('./src/discordNotifier');
const { genres } = require('./src/newswireApi');
const articleStore = require('./src/articleStore');

// Starts polling immediately
new NewswirePoller({
    genre: 'gta_online',
    tagId: genres.gta_online,
    store: articleStore, // Remembers delivered articles in config/newswire_articles.json
    notifier: new DiscordNotifier({
        webhookUrl: 'https://discord.com/api/webhooks/...', // null disables Discord
        profileName: 'My Tracker',
        dateFormat: 'DD/MM/YYYY' // or 'MM/DD/YYYY'
    }),
    onRSSUpdate: (items) => console.log(items.length), // Called when enableRSS is true
    options: {
        enableRSS: true,
        refreshInterval: 7200000, // Milliseconds (default: 2 hours)
        checkLimit: 5 // Default: 5
    }
});
```

## Support this project

<p align="center"><sub><sub>
  <a href="https://github.com/sponsors/NightMean"><img src="https://raw.githubusercontent.com/NightMean/NightMean/main/assets/sponsors/sponsor-github.png" width="184" height="37" alt="Sponsor NightMean on GitHub"></a>
  <a href="https://www.buymeacoffee.com/nightmean"><img src="https://raw.githubusercontent.com/NightMean/NightMean/main/assets/sponsors/sponsor-buy-me-a-coffee.png" width="132" height="37" alt="Buy me a coffee"></a>
  <a href="https://ko-fi.com/nightmean"><img src="https://raw.githubusercontent.com/NightMean/NightMean/main/assets/sponsors/sponsor-ko-fi.png" width="184" height="37" alt="Support me on Ko-fi"></a>
</sub></sub></p>

## Credits
- [Rockstar Games Newswire](https://www.rockstargames.com/newswire)
- [Puppeteer](https://www.npmjs.com/package/puppeteer) (Virtual browser for network tracing)
- [Feed](https://www.npmjs.com/package/feed) (RSS 2.0 generator)
- [js-yaml](https://www.npmjs.com/package/js-yaml) (YAML configuration parser)
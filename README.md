# Karaoke Room

Up to 5 people, one shared song queue, joined by a 5-letter code.
Runs in the phone browser on iPhone and Android. Needs Node 18+.

## Run on your computer
    node server.js
Open http://localhost:3000. Phones on the same Wi-Fi can open
http://YOUR-COMPUTER-IP:3000

## Put it online (friends anywhere)
Upload these files to a GitHub repository, create a Node web service on a host
such as Render, with start command `node server.js`. Add the YT_API_KEY setting
there. Use the https address it gives you.

## Turn on search by song name
1. In Google Cloud Console, create a project and enable "YouTube Data API v3".
2. Create an API key.
3. Start with: YT_API_KEY=your_key node server.js
Without a key, pasting YouTube links still works.
The free daily quota only allows a limited number of searches.

## Install on phones
iPhone (Safari): Share > Add to Home Screen.
Android (Chrome): menu > Add to Home screen.

## Limits
- Some YouTube videos block playback outside YouTube.
- No microphone or voice chat. Friends far apart need a separate call,
  and singing exactly together will lag.
- Rooms are cleared if the server restarts.

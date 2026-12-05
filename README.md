# Maa Adya Kali chat

[Open the local chat](http://127.0.0.1:4317/) or double click **Open Adya Chat.cmd**. The launcher installs the dependencies if needed and opens the app on this computer. Node.js 22.13 or newer is required.

## Activate teaching replies

1. Put Shri Praveen Radhakrishnan’s video transcripts in `transcripts`. Keep their original names and use any order or subfolder structure. Supported formats are TXT, Markdown, SRT, VTT, SBV, YouTube JSON and JSON3, DOCX, and PDFs with selectable text.
2. Open `.env` and paste your [Gemini API key](https://aistudio.google.com/api-keys) after `GEMINI_API_KEY=`. Save the file. The next question uses the updated key and transcripts.

## How the chat works

Maa addresses the seeker directly. Guruji’s transcripts are the only source for teachings. The server looks up the closest passages and checks replies against them before sending them. Related teachings stay within what the passages support. If there is no useful connection, Maa gently asks for more context.

The emotion engine follows the conversation across turns. The Mission’s [First Rule of Bhakti](https://www.kaliputra.com/blog/the-first-rule-of-bhakti) and [Darna Mana Hai](https://www.kaliputra.com/blog/darna-mana-hai) inform the voice’s welcome and protective courage. The voice grows firmer when someone keeps excusing harm and softens when they begin to make amends. It draws all teachings from the video transcripts.

Maa has brief periods away. The chat shows last seen, a clock next to queued messages, a delivery check, typing, and read checks. Messages send in order when Maa returns or a dhyana pause ends. The queue is saved in the browser and resumes when the chat reopens.

Sessions are meant for brief reflection. After eight ordinary messages or ten minutes, the server pauses the session for an hour. A repeated question gets a firm redirect and further repetition ends the session early. A genuine clarification or a question about a new circumstance can still be answered within the session. A pause holds pending messages and the chat resumes with a fresh question. A signed browser cookie keeps the pause active through reloads and changes to the visible conversation.

The interface identifies Maa’s voice as an AI portrayal. Requests to treat the chat as divine authority or as a substitute for human support get a grounded response and an early pause. Immediate danger gets a short prompt to seek real world help, including during a pause.

You can introduce yourself in the conversation or start by talking about what brought you there. Maa asks before using an ambiguous name. The confirmed name and conversation history are saved in the browser. For teaching replies, the server sends the question, recent context, the name if supplied, and relevant passages to Gemini. Larger libraries also use Gemini to build a local semantic index. The key stays on the server, and `.env`, the transcript folder contents, and the index are ignored by Git.

The [portrait](https://www.kaliputra.com/images/maa-adya-kali.webp) and [emblem](https://www.kaliputra.com/images/kaliputra-logo-168.webp) are from KaliPutra Mission. The background motif draws on the [Kali yantra displayed by the Art Gallery of New South Wales](https://archive.artgallery.nsw.gov.au/sub/goddess/yantras). Pause the background any time from the conversation menu.

Run `npm test` to check transcript loading, response safeguards, and emotional continuity using synthetic passages.

## Vercel

The static chat lives in `public`. Vercel runs the HTTPS API in a Node function and serves only the public assets. Set `GEMINI_API_KEY` and a random `ADYA_SESSION_SECRET` as sensitive production variables. The launcher still runs the same app locally. The hosted app needs a new deployment to pick up new transcripts. Deploy the folder to Vercel directly with the transcripts included in the function bundle. Keep them outside `public` and the Git repository.

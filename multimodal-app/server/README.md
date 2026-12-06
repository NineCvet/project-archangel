# Private comparison server

Run this server on your PC to compare Archangel's on-device results with Ollama or OpenAI. Use **Archangel** or **O1** for online requests. Child profiles are restricted to offline use.

## Start the server

1. Choose a provider.
   - **Ollama** runs on your PC. Install it, start it, then run `ollama pull qwen3.5:2b` to fetch the default text and image model. [Ollama](https://docs.ollama.com/api/introduction) · [Model page](https://ollama.com/library/qwen3.5)
   - **OpenAI** uses an API key. Set `OPENAI_API_KEY` in your PC terminal before starting the server. The app's Settings list the available providers and models. [API pricing](https://developers.openai.com/api/docs/pricing)
2. In PowerShell, open the `multimodal-app` directory. Set a private access code of at least 16 characters and start the server.

   ```powershell
   $env:ARCHANGEL_ACCESS_CODE = '<your-long-random-code>'
   npm run assistant:server
   ```

   The server listens on `127.0.0.1:8787`. Set `ARCHANGEL_OLLAMA_MODEL` before starting if you pulled a different Ollama model.
3. Sign in to the same Tailscale tailnet on the PC and phone. In a second PC terminal, run `tailscale serve 8787` and copy the private HTTPS URL it prints. [Tailscale Serve setup](https://tailscale.com/docs/features/tailscale-serve)
4. In Archangel, open **Settings → Set up optional online mode**. Enter the private URL and access code, choose a provider, and tap **Use online conversation**. Keep your OpenAI API key in the PC environment.

## Requests and costs

- Text goes through `/assistant`. The app sends a frame to `/vision` when you choose an online camera scan.
- **GPT-Transcribe** is optional and needs an OpenAI key. It sends 16 kHz mono WAV and can use saved item names as hints. **Whisper** runs on the phone.
- OpenAI text and image requests use `store: false`, a model allowlist, an output limit, and request limits. The server logs model, usage, estimated cost, and latency. Questions, saved context, images, audio, and transcripts are excluded from these logs.
- `ARCHANGEL_DAILY_USD_CAP` defaults to `$2`. It is an in-memory estimate that resets when the server restarts. A request can push the estimate past the cap because the server receives actual usage after the request. API billing follows the provider's rates.

## Verify locally

Run `node --test server/assistant-server.test.mjs` from `multimodal-app`. The tests use mock upstream responses and need no account or network access.

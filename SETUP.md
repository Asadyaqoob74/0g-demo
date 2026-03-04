# 0G Storage API - Setup Guide

## Prerequisites

- Node.js (v18 or higher recommended)
- npm or yarn
- A valid 0G private key

## Installation

1. Install dependencies:
```bash
npm install
```

## Configuration

1. Create a `.env` file in the root directory with the following variables:

```env
# Required: Your 0G private key (without 0x prefix)
ZG_PRIVATE_KEY=your_private_key_here

# Optional: 0G RPC URL (defaults to testnet)
ZG_RPC_URL=https://evmrpc-testnet.0g.ai/

# Optional: 0G Indexer RPC (defaults to testnet)
ZG_INDEXER_RPC=https://indexer-storage-testnet-turbo.0g.ai

# Optional: Server port (defaults to 9090)
PORT=9090

# Optional: CORS origins (comma-separated)
# CORS_ORIGINS=http://localhost:3000,https://example.com
```

**Important:** The `ZG_PRIVATE_KEY` is required. Without it, the server will not start.

## Running the Server

Start the server:
```bash
npm start
```

Or run in development mode with auto-reload:
```bash
npm run dev
```

The server will start on `http://localhost:9090` (or the port specified in `.env`).

## API Endpoints

See `API_CURL_COMMANDS.md` for detailed cURL commands and Postman setup instructions.

### Available Endpoints:

1. `GET /api/0g/debug/config` - Get server configuration
2. `GET /api/0g/debug/balance` - Check wallet balance (important for troubleshooting)
3. `POST /api/0g/upload-file` - Upload a file
4. `POST /api/0g/upload-json` - Upload JSON data
5. `GET /api/0g/download/:rootHash` - Download a file by rootHash
6. `GET /api/0g/json/:rootHash` - Download and parse JSON by rootHash

## Troubleshooting

### Insufficient Funds Error

If you get an error like `"insufficient funds"` when uploading, your wallet doesn't have enough testnet tokens to pay for gas fees.

**Solution:**
1. Check your wallet balance using the debug endpoint:
   ```bash
   curl -X GET http://localhost:9090/api/0g/debug/balance
   ```

2. Get testnet tokens:
   - Visit the 0G testnet faucet (if available)
   - Check the [0G Documentation](https://docs.0g.ai) for faucet links
   - Join the 0G Discord/Telegram community to request testnet tokens
   - Your wallet address: Check the `/api/0g/debug/config` endpoint

3. After receiving tokens, verify your balance again before attempting uploads.

### Other Common Issues

- **Error: Missing ZG_PRIVATE_KEY**: Make sure your `.env` file exists and contains a valid private key
- **Port already in use**: Change the `PORT` in `.env` or stop the process using that port
- **CORS errors**: Add your frontend origin to `CORS_ORIGINS` in `.env`


# Fix: Insufficient Funds Error

## Problem

When uploading files, you're getting this error:
```json
{
  "error": "0G upload error: Error: Failed to submit transaction: Error: insufficient funds..."
}
```

## Cause

Your wallet address doesn't have enough testnet tokens to pay for gas fees. Every blockchain transaction requires gas fees paid in the network's native token.

## Solution

### Step 1: Check Your Wallet Balance

**Restart your server first** to get the new balance endpoint:
1. Stop the current server (Ctrl+C in the terminal where it's running)
2. Start it again: `npm start`

Then check your balance:
```bash
curl -X GET http://localhost:9090/api/0g/debug/balance
```

Or in Postman:
- Method: GET
- URL: `http://localhost:9090/api/0g/debug/balance`

### Step 2: Get Your Wallet Address

```bash
curl -X GET http://localhost:9090/api/0g/debug/config
```

Your wallet address is shown in the `signer` field (e.g., `0x95e2ae109ce6bb0a0bb7c6d72de0413598e3d9af`)

### Step 3: Get Testnet Tokens

You need to get testnet tokens for your wallet. Here are the options:

1. **0G Testnet Faucet** (if available):
   - Check the [0G Documentation](https://docs.0g.ai)
   - Look for "testnet faucet" or "get testnet tokens"
   - Enter your wallet address to receive tokens

2. **0G Community**:
   - Join 0G Discord or Telegram
   - Request testnet tokens in the community channels
   - Provide your wallet address

3. **Alternative**:
   - Check if there's a faucet link in the 0G testnet explorer
   - Some testnets have faucets that require social media verification

### Step 4: Verify Balance

After receiving tokens, check your balance again:
```bash
curl -X GET http://localhost:9090/api/0g/debug/balance
```

You should see:
```json
{
  "hasFunds": true,
  "balance": "0.1",  // or higher
  "message": "✅ Wallet has funds"
}
```

### Step 5: Retry Upload

Once you have funds, try uploading again:
```bash
curl -X POST http://localhost:9090/api/0g/upload-file -F "file=@yourfile.txt"
```

## Quick Commands Reference

```bash
# Check balance
curl -X GET http://localhost:9090/api/0g/debug/balance

# Get wallet address
curl -X GET http://localhost:9090/api/0g/debug/config

# Upload file (after getting tokens)
curl -X POST http://localhost:9090/api/0g/upload-file -F "file=@test.txt"
```

## Notes

- Testnet tokens have no real value - they're only for testing
- You may need to request tokens multiple times if you run out
- Gas fees vary based on network congestion
- Keep some tokens in reserve for multiple uploads


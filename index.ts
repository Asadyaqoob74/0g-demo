import 'dotenv/config';

import express from 'express';
import cors from 'cors';
import type { CorsOptions } from 'cors';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { promises as fsp } from 'fs';

import { ZgFile, Indexer, Uploader, StorageNode, getFlowContract } from '@0glabs/0g-ts-sdk';
import { ethers } from 'ethers';

// ==================== CONFIG & ENV ====================

const PORT = Number(process.env.PORT || 9090);

// 0G env
const ZG_RPC_URL = process.env.ZG_RPC_URL || 'https://evmrpc-testnet.0g.ai/';
const ZG_INDEXER_RPC =
  process.env.ZG_INDEXER_RPC ||
  'https://indexer-storage-testnet-turbo.0g.ai';
const ZG_PRIVATE_KEY = process.env.ZG_PRIVATE_KEY || '';
// Optional: override the flow contract address reported by storage nodes.
// Set ZG_FLOW_CONTRACT in .env when the testnet has been reset/upgraded and
// the node-reported address is stale. Current Galileo address:
// 0x56A565685C9992BF5ACafb940ff68922980DBBC5
const ZG_FLOW_CONTRACT = process.env.ZG_FLOW_CONTRACT || '';

if (!ZG_PRIVATE_KEY) {
  console.error('❌ Missing ZG_PRIVATE_KEY in .env');
  process.exit(1);
}

// CORS origins
const envOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean)
  : [];

const devOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost',
  'http://localhost:80',
  'http://127.0.0.1',
  'http://127.0.0.1:80',
];
const allowedOriginSet = new Set<string>([...envOrigins, ...devOrigins]);
const allowedOrigins = Array.from(allowedOriginSet.values());
const allowAllOrigins = allowedOrigins.length === 0;

const isOriginAllowed = (origin?: string | null): boolean => {
  if (!origin) return true;
  // 'null' origin comes from file:// — allow in dev
  if (origin === 'null') return true;
  if (allowAllOrigins) return true;
  return allowedOriginSet.has(origin);
};

const corsOptions: CorsOptions = {
  origin(origin, callback) {
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS origin not allowed: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'Accept',
    'Origin',
  ],
  exposedHeaders: ['Content-Disposition'],
  maxAge: 86400,
};

// ==================== 0G CLIENTS ====================

const zgProvider = new ethers.JsonRpcProvider(ZG_RPC_URL);
const zgSigner = new ethers.Wallet(ZG_PRIVATE_KEY, zgProvider);
const zgIndexer = new Indexer(ZG_INDEXER_RPC);

// ABI for the upgraded Flow contract.
// The testnet contract was upgraded: Submission now wraps the data inside a
// nested `data` field and adds a mandatory `submitter` address field.
// SDK 0.3.3 still sends the old flat struct → selector mismatch → bare revert.
// We intercept the SDK's submit call and rewrap the payload ourselves.
const NEW_SUBMIT_ABI = [
  'function submit(((uint256 length, bytes tags, (bytes32 root, uint256 height)[] nodes) data, address submitter) submission) payable returns (uint256, bytes32, uint256, uint256)',
];

/**
 * Upload a ZgFile to 0G Storage.
 *
 * Patches the SDK's flow contract so that the on-chain `submit()` call uses
 * the new struct format { data: {length,tags,nodes}, submitter: address }
 * instead of the old flat format the SDK encodes internally.
 */
async function zgUpload(file: ZgFile): Promise<[string | null, string | null, Error | null]> {
  const [clients, selectErr] = await zgIndexer['selectNodes'](1);
  if (selectErr != null || !clients?.length) {
    return [null, null, new Error('Failed to select storage nodes: ' + selectErr)];
  }

  const status = await clients[0].getStatus();
  if (status == null) {
    return [null, null, new Error('Failed to get status from storage node')];
  }
  console.log('First selected node status :', status);
  console.log('Selected nodes:', clients);

  const flowAddress = ZG_FLOW_CONTRACT || status.networkIdentity.flowAddress;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const flow = getFlowContract(flowAddress, zgSigner as any);

  // Contract instance using the new ABI to actually send the transaction.
  const newFlowContract = new ethers.Contract(flowAddress, NEW_SUBMIT_ABI, zgSigner);
  const signerAddress = await zgSigner.getAddress();

  // Monkey-patch flow.getFunction('submit') so the Uploader transparently
  // wraps the old flat submission into the new nested struct before sending.
  const originalGetFunction = flow.getFunction.bind(flow);
  (flow as any).getFunction = (name: string) => {
    if (name === 'submit') {
      return {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        send: async (oldSubmission: any, txOpts: any) => {
          const wrapped = { data: oldSubmission, submitter: signerAddress };
          console.log('[0G] Submitting with new struct format, submitter:', signerAddress);
          return newFlowContract.getFunction('submit').send(wrapped, txOpts);
        },
      };
    }
    return originalGetFunction(name);
  };

  const uploader = new Uploader(
    clients,
    ZG_RPC_URL,
    flow,
    /* gasPrice */ BigInt(0),
    /* gasLimit */ BigInt(0),
  );

  const uploadOpts = {
    tags: '0x' as `0x${string}`,
    finalityRequired: true,
    taskSize: 10,
    expectedReplica: 1,
    skipTx: false,
    fee: BigInt(0),
  };

  const [result, uploadErr] = await uploader.uploadFile(file, uploadOpts, undefined);
  if (uploadErr != null) {
    return [null, null, new Error('0G upload error: ' + uploadErr)];
  }
  return [result.txHash, result.rootHash, null];
}

// We don't really need an async init, but we can test the connection:
async function check0GConnection() {
  try {
    const net = await zgProvider.getNetwork();
    console.log('✅ 0G provider network:', net);
    const addr = await zgSigner.getAddress();
    console.log('✅ 0G signer address:', addr);
  } catch (e) {
    console.error('❌ 0G connection check failed:', e);
  }
}
check0GConnection().catch(() => {});

// ==================== EXPRESS APP SETUP ====================

const app = express();

// manual CORS pre-processing (similar to your CESS server)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const originIsAllowed = isOriginAllowed(origin);

  if (originIsAllowed) {
    // For file:// requests the browser sends the string "null" — must echo it back
    res.setHeader('Access-Control-Allow-Origin', origin ?? '*');
    if (origin && origin !== 'null') {
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else {
      res.removeHeader('Access-Control-Allow-Credentials');
    }
  } else if (allowedOrigins.length > 0) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigins[0]);
    res.removeHeader('Access-Control-Allow-Credentials');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.removeHeader('Access-Control-Allow-Credentials');
  }

  res.setHeader('Vary', 'Origin');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Requested-With, Accept, Origin',
  );
  res.setHeader(
    'Access-Control-Allow-Methods',
    'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  );
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');

  if (req.method === 'OPTIONS') {
    if (!originIsAllowed) {
      res.status(403).json({ error: `CORS origin not allowed: ${origin}` });
      return;
    }
    res.sendStatus(204);
    return;
  }

  if (!originIsAllowed) {
    res.status(403).json({ error: `CORS origin not allowed: ${origin}` });
    return;
  }

  next();
});

app.use(cors(corsOptions));
app.use(express.json({ limit: '10mb' }));

// Multer for file uploads
const upload = multer({ dest: 'uploads/' });

// ==================== HELPERS ====================

async function safeUnlink(filePath: string) {
  try {
    await fsp.unlink(filePath);
  } catch {
    // ignore
  }
}

// ==================== DEBUG ROUTES ====================

app.get('/api/0g/debug/config', async (_req, res) => {
  try {
    const addr = await zgSigner.getAddress();
    res.json({
      rpcUrl: ZG_RPC_URL,
      indexerRpc: ZG_INDEXER_RPC,
      signer: addr,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message || String(e) });
  }
});

// Check wallet balance
app.get('/api/0g/debug/balance', async (_req, res) => {
  try {
    const addr = await zgSigner.getAddress();
    const balance = await zgProvider.getBalance(addr);
    const balanceInEth = ethers.formatEther(balance);
    const network = await zgProvider.getNetwork();
    
    res.json({
      address: addr,
      balance: balanceInEth,
      balanceWei: balance.toString(),
      network: {
        name: network.name,
        chainId: Number(network.chainId),
      },
      hasFunds: balance > 0n,
      message: balance === 0n 
        ? '⚠️ Wallet has no funds. You need testnet tokens to pay for gas fees. See documentation for faucet information.'
        : '✅ Wallet has funds',
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message || String(e) });
  }
});

// ==================== 0G ROUTES ====================

// 1) Upload any file via multipart form-data
//    POST /api/0g/upload-file  (field name: "file")
app.post(
  '/api/0g/upload-file',
  upload.single('file'),
  async (req, res): Promise<void> => {
    const localPath = req.file?.path;

    try {
      if (!localPath) {
        res.status(400).json({ error: 'No file uploaded' });
        return;
      }

      console.log('[0G upload-file] localPath:', localPath);

      // Create ZgFile from path
      const file = await ZgFile.fromFilePath(localPath);

      // Build Merkle tree
      const [tree, treeErr] = await file.merkleTree();
      if (treeErr !== null) {
        await file.close();
        throw new Error(`Merkle tree error: ${treeErr}`);
      }

      const rootHash = tree?.rootHash();
      console.log('[0G upload-file] rootHash:', rootHash);

      // Upload to 0G (uses ZG_FLOW_CONTRACT override if set)
      const [tx, , uploadErr] = await zgUpload(file);

      await file.close();

      if (uploadErr !== null) {
        throw uploadErr;
      }

      console.log('[0G upload-file] tx:', tx);

      res.json({
        success: true,
        rootHash,
        txHash: tx,
        originalName: req.file?.originalname || 'unknown',
        size: req.file?.size || 0,
        mimeType: req.file?.mimetype || 'application/octet-stream',
      });
    } catch (e: any) {
      console.error('[0G upload-file] error:', e);
      res.status(500).json({ error: e.message || String(e) });
    } finally {
      if (localPath) {
        safeUnlink(localPath).catch(() => {});
      }
    }
  },
);

// 2) Upload JSON body directly -> store as file on 0G
//    POST /api/0g/upload-json
app.post('/api/0g/upload-json', async (req, res): Promise<void> => {
  try {
    const body = req.body;

    if (!body) {
      res.status(400).json({ error: 'Missing JSON body' });
      return;
    }

    const jsonString =
      typeof body === 'string' ? body : JSON.stringify(body, null, 2);

    // write to temp file
    const tmpDir = path.join('uploads', '0g-json');
    await fsp.mkdir(tmpDir, { recursive: true });
    const tmpPath = path.join(tmpDir, `json_${Date.now()}.json`);
    await fsp.writeFile(tmpPath, jsonString, 'utf8');

    // build ZgFile
    const file = await ZgFile.fromFilePath(tmpPath);

    // merkle tree
    const [tree, treeErr] = await file.merkleTree();
    if (treeErr !== null) {
      await file.close();
      await safeUnlink(tmpPath);
      throw new Error(`Merkle tree error: ${treeErr}`);
    }

    const rootHash = tree?.rootHash();
    console.log('[0G upload-json] rootHash:', rootHash);

    // upload (uses ZG_FLOW_CONTRACT override if set)
    const [tx, , uploadErr] = await zgUpload(file);
    await file.close();
    await safeUnlink(tmpPath);

    if (uploadErr !== null) {
      throw uploadErr;
    }

    console.log('[0G upload-json] tx:', tx);

    res.json({
      success: true,
      rootHash,
      txHash: tx,
      message: 'JSON uploaded to 0G Storage successfully',
    });
  } catch (e: any) {
    console.error('[0G upload-json] error:', e);
    res.status(500).json({ error: e.message || String(e) });
  }
});

// 3) Download raw file by rootHash
//    GET /api/0g/download/:rootHash
app.get(
  '/api/0g/download/:rootHash',
  async (req, res): Promise<void> => {
    const rootHash = req.params.rootHash;

    try {
      console.log('[0G download] rootHash:', rootHash);

      const tmpDir = path.join('downloads', '0g');
      await fsp.mkdir(tmpDir, { recursive: true });
      const tmpPath = path.join(tmpDir, `${rootHash}.tmp`);

      // withProof = true
      const err = await zgIndexer.download(rootHash, tmpPath, true);
      if (err !== null) {
        throw new Error(`0G download error: ${err}`);
      }

      // Try to detect if it's JSON
      let fileName = `${rootHash}.bin`;
      let contentType = 'application/octet-stream';
      
      try {
        const stats = await fsp.stat(tmpPath);
        // Only check if file is reasonably small (less than 10MB)
        if (stats.size < 10 * 1024 * 1024 && stats.size > 0) {
          const content = await fsp.readFile(tmpPath, 'utf8');
          const trimmed = content.trim();
          
          // Check if it looks like JSON (starts with { or [ and ends with } or ])
          if (trimmed.length > 0 && 
              ((trimmed.startsWith('{') && trimmed.endsWith('}')) || 
               (trimmed.startsWith('[') && trimmed.endsWith(']')))) {
            try {
              // Validate it's valid JSON
              JSON.parse(content);
              fileName = `${rootHash}.json`;
              contentType = 'application/json; charset=utf-8';
              console.log('[0G download] Detected JSON file');
            } catch (parseErr) {
              // Not valid JSON, keep as binary
              console.log('[0G download] Not valid JSON, treating as binary');
            }
          }
        }
      } catch (readErr) {
        // If reading fails, treat as binary
        console.log('[0G download] Could not read file as text, treating as binary');
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.download(tmpPath, fileName, (downloadErr) => {
        safeUnlink(tmpPath).catch(() => {});
        if (downloadErr) {
          console.error('[0G download] send error:', downloadErr);
        }
      });
    } catch (e: any) {
      console.error('[0G download] error:', e);
      res.status(500).json({ error: e.message || String(e), rootHash });
    }
  },
);

// 4) Download JSON by rootHash and return parsed object
//    GET /api/0g/json/:rootHash
app.get('/api/0g/json/:rootHash', async (req, res): Promise<void> => {
  const rootHash = req.params.rootHash;

  try {
    console.log('[0G json] rootHash:', rootHash);

    const tmpDir = path.join('downloads', '0g-json');
    await fsp.mkdir(tmpDir, { recursive: true });
    const tmpPath = path.join(tmpDir, `${rootHash}.json`);

    const err = await zgIndexer.download(rootHash, tmpPath, true);
    if (err !== null) {
      throw new Error(`0G download error: ${err}`);
    }

    const content = await fsp.readFile(tmpPath, 'utf8');
    await safeUnlink(tmpPath);

    let json: any;
    try {
      json = JSON.parse(content);
    } catch {
      res.status(500).json({
        error: 'Downloaded file is not valid JSON',
        rootHash,
      });
      return;
    }

    res.json(json);
  } catch (e: any) {
    console.error('[0G json] error:', e);
    res.status(500).json({ error: e.message || String(e), rootHash });
  }
});

// ==================== SERVER START ====================

app.listen(PORT, () => {
  console.log(`🚀 0G Storage API listening on http://localhost:${PORT}`);
  console.log(`0G RPC:      ${ZG_RPC_URL}`);
  console.log(`0G INDEXER:  ${ZG_INDEXER_RPC}`);
});

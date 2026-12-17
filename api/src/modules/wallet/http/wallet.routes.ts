import { Router } from 'express';
import { z } from 'zod';
import { authenticate, memberOnly } from '../../auth/http/auth.middleware';
import { MAX_TOPUP_CENTS, MIN_TOPUP_CENTS } from '../domain/money';
import * as wallet from '../services/wallet.service';

const topUpSchema = z.object({
  paymentId: z.string().trim().min(8).max(100),
  amountCents: z.number().int().min(MIN_TOPUP_CENTS).max(MAX_TOPUP_CENTS),
});
const listSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(40).optional(),
});

export const walletRouter = Router();
walletRouter.use('/wallet', authenticate, memberOnly);

walletRouter.get('/wallet', async (req, res) => {
  res.json({ balanceCents: await wallet.getBalance(req.auth!.id) });
});

walletRouter.get('/wallet/transactions', async (req, res) => {
  res.json(await wallet.listTransactions(req.auth!.id, listSchema.parse(req.query)));
});

// Mock payment endpoint: safe to call repeatedly with the same paymentId.
walletRouter.post('/wallet/top-ups', async (req, res) => {
  const { entry, created } = await wallet.topUp(req.auth!.id, topUpSchema.parse(req.body));
  res.status(created ? 201 : 200).json({ entry, balanceAfterCents: entry.balanceAfterCents });
});

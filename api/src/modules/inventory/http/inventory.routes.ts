import { Router } from 'express';
import { z } from 'zod';
import { authenticate, librarianOnly, memberOnly } from '../../auth/http/auth.middleware';
import { User } from '../../auth/repositories/user.model';
import { LOAN_STATUSES } from '../repositories/loan.model';
import * as inventory from '../services/inventory.service';

const listSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(40).optional(),
  status: z.enum([...LOAN_STATUSES, 'open']).optional(),
});
const librarianListSchema = listSchema.extend({
  memberId: z.string().max(40).optional(),
  memberEmail: z.string().trim().toLowerCase().max(200).optional(),
});

export const inventoryRouter = Router();

// ---- Member ----
inventoryRouter.post('/books/:id/holds', authenticate, memberOnly, async (req, res) => {
  res.status(201).json(await inventory.placeHold(req.auth!.id, String(req.params.id)));
});
inventoryRouter.post('/books/:id/waitlist', authenticate, memberOnly, async (req, res) => {
  res.status(201).json(await inventory.joinWaitlist(req.auth!.id, String(req.params.id)));
});
inventoryRouter.delete('/books/:id/waitlist', authenticate, memberOnly, async (req, res) => {
  await inventory.leaveWaitlist(req.auth!.id, String(req.params.id));
  res.status(204).end();
});
inventoryRouter.get('/waitlist', authenticate, memberOnly, async (req, res) => {
  res.json({ items: await inventory.listMyWaitlist(req.auth!.id) });
});
inventoryRouter.get('/loans', authenticate, memberOnly, async (req, res) => {
  const { status, ...page } = listSchema.parse(req.query);
  res.json(await inventory.listLoans({ memberId: req.auth!.id, status }, page));
});
inventoryRouter.post('/loans/:id/cancel', authenticate, memberOnly, async (req, res) => {
  res.json(await inventory.cancelHold(req.auth!.id, String(req.params.id)));
});

// ---- Librarian ----
inventoryRouter.get('/librarian/loans', authenticate, librarianOnly, async (req, res) => {
  const { status, memberEmail, memberId, ...page } = librarianListSchema.parse(req.query);
  let member = memberId;
  if (memberEmail) {
    const user = await User.findOne({ email: memberEmail }, { _id: 1 }).lean();
    if (!user) return void res.json({ items: [], nextCursor: null });
    member = user._id.toString();
  }
  res.json(await inventory.listLoans({ memberId: member, status }, page));
});
inventoryRouter.post('/librarian/loans/:id/pickup', authenticate, librarianOnly, async (req, res) => {
  res.json(await inventory.confirmPickup(String(req.params.id)));
});
inventoryRouter.post('/librarian/loans/:id/return', authenticate, librarianOnly, async (req, res) => {
  res.json(await inventory.returnLoan(String(req.params.id)));
});

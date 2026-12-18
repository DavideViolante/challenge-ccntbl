import { Router } from 'express';
import { authenticate, librarianOnly } from '../../auth/http/auth.middleware';
import * as catalogue from '../services/catalogue.service';
import { bookInputSchema, bookPatchSchema, searchQuerySchema } from './catalogue.schemas';

export const catalogueRouter = Router();

catalogueRouter.use('/books', authenticate);

catalogueRouter.get('/books', async (req, res) => {
  res.json(await catalogue.searchBooks(searchQuerySchema.parse(req.query)));
});

// Changes rarely, so browsers may reuse it for a day (private: the route requires a session).
catalogueRouter.get('/books/years', async (_req, res) => {
  res.set('Cache-Control', 'private, max-age=86400');
  res.json(await catalogue.getYearRange());
});

catalogueRouter.get('/books/:id', async (req, res) => {
  res.json({ book: await catalogue.getBook(String(req.params.id)) });
});

catalogueRouter.post('/books', librarianOnly, async (req, res) => {
  res.status(201).json({ book: await catalogue.createBook(bookInputSchema.parse(req.body)) });
});

catalogueRouter.patch('/books/:id', librarianOnly, async (req, res) => {
  res.json({ book: await catalogue.updateBook(String(req.params.id), bookPatchSchema.parse(req.body)) });
});

catalogueRouter.delete('/books/:id', librarianOnly, async (req, res) => {
  await catalogue.deleteBook(String(req.params.id));
  res.status(204).end();
});

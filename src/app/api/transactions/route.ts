import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { requireUser } from '@/lib/require-user';
import { db } from '@/lib/db';
import { Transaction } from '@/types';

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json({ error: 'Login diperlukan.' }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const isTrash = searchParams.get('trash') === 'true';

    if (isTrash) {
      const trashItems = await db.getTrashTransactions(user.id);
      return NextResponse.json(trashItems);
    }

    const transactions = await db.getTransactions(user.id);
    return NextResponse.json(transactions);
  } catch (error) {
    console.error('Failed to get transactions:', error);
    return NextResponse.json({ error: 'Failed to fetch transactions' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json({ error: 'Login diperlukan.' }, { status: 401 });
    }
    const body = await request.json();

    // 1. Action: Restore from trash
    if (body.action === 'restore') {
      if (!body.id) {
        return NextResponse.json({ error: 'Transaction ID is required' }, { status: 400 });
      }
      await db.restoreTransaction(user.id, body.id);
      return NextResponse.json({ success: true, id: body.id, action: 'restore' });
    }

    // 2. Action: Empty all trash
    if (body.action === 'empty_trash') {
      await db.emptyTrash(user.id);
      return NextResponse.json({ success: true, action: 'empty_trash' });
    }

    // 3. Normal create transaction
    const amount = Number(body.amount);
    if (typeof body.title !== 'string' || !body.title.trim() ||
        !Number.isSafeInteger(amount) || amount <= 0 ||
        !['income', 'expense'].includes(body.type) ||
        typeof body.category !== 'string' || !body.category.trim()) {
      return NextResponse.json({ error: 'Data transaksi tidak valid.' }, { status: 400 });
    }
    const xpReward = 25;
    const newTx: Transaction = {
      id: `tx-${crypto.randomUUID()}`,
      title: body.title.trim(),
      amount,
      type: body.type,
      category: body.category,
      date: body.date || new Date().toISOString().split('T')[0],
      xpEarned: xpReward,
    };

    const updatedStats = await db.addTransactionWithXp(user.id, newTx);

    return NextResponse.json({ transaction: newTx, stats: updatedStats });
  } catch (error) {
    console.error('Failed to create/handle transaction:', error);
    return NextResponse.json({ error: 'Failed to handle transaction' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json({ error: 'Login diperlukan.' }, { status: 401 });
    }
    const body = await request.json();
    if (!body.id) {
      return NextResponse.json({ error: 'Transaction ID is required' }, { status: 400 });
    }
    const amount = Number(body.amount);
    if (typeof body.title !== 'string' || !body.title.trim() ||
        !Number.isSafeInteger(amount) || amount <= 0 ||
        !['income', 'expense'].includes(body.type) ||
        typeof body.category !== 'string' || !body.category.trim()) {
      return NextResponse.json({ error: 'Data transaksi tidak valid.' }, { status: 400 });
    }

    const updatedTx: Transaction = {
      id: body.id,
      title: body.title,
      amount,
      type: body.type,
      category: body.category,
      date: body.date || new Date().toISOString().split('T')[0],
      xpEarned: Number(body.xpEarned) || 25,
    };

    const saved = await db.updateTransaction(user.id, updatedTx);
    return NextResponse.json({ transaction: saved });
  } catch (error) {
    console.error('Failed to update transaction:', error);
    return NextResponse.json({ error: 'Failed to update transaction' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json({ error: 'Login diperlukan.' }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const isPermanent = searchParams.get('permanent') === 'true';

    if (!id) {
      return NextResponse.json({ error: 'Transaction ID is required' }, { status: 400 });
    }

    if (isPermanent) {
      await db.permanentDeleteTransaction(user.id, id);
      return NextResponse.json({ success: true, id, permanent: true });
    } else {
      await db.deleteTransaction(user.id, id);
      return NextResponse.json({ success: true, id, permanent: false });
    }
  } catch (error) {
    console.error('Failed to delete transaction:', error);
    return NextResponse.json({ error: 'Failed to delete transaction' }, { status: 500 });
  }
}


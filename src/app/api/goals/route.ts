import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { requireUser } from '@/lib/require-user';
import { db } from '@/lib/db';
import { Goal } from '@/types';

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json({ error: 'Login diperlukan.' }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    if (searchParams.get('topups') === 'true') {
      const topups = await db.getGoalTopups(user.id);
      return NextResponse.json(topups);
    }
    const goals = await db.getGoals(user.id);
    return NextResponse.json(goals);
  } catch (error) {
    console.error('Failed to get goals:', error);
    return NextResponse.json({ error: 'Failed to fetch goals' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json({ error: 'Login diperlukan.' }, { status: 401 });
    }
    const body = await request.json();

    if (body.action === 'lock_in') {
      const { id } = body;
      await db.toggleLockInGoal(user.id, id);
      const updatedGoals = await db.getGoals(user.id);
      return NextResponse.json({ goals: updatedGoals });
    }

    if (body.action === 'topup') {
      const { id, amount, date } = body;
      const value = Number(amount);
      if (typeof id !== 'string' || !Number.isSafeInteger(value) || value <= 0) {
        return NextResponse.json({ error: 'Nominal top up tidak valid.' }, { status: 400 });
      }
      const updatedStats = await db.topUpGoalWithXp(user.id, id, value, date || new Date().toISOString().slice(0, 10));

      const updatedGoals = await db.getGoals(user.id);
      return NextResponse.json({ goals: updatedGoals, stats: updatedStats });
    }

    // Default: create new goal
    const targetAmount = Number(body.targetAmount);
    if (typeof body.title !== 'string' || !body.title.trim() ||
        !Number.isSafeInteger(targetAmount) || targetAmount <= 0) {
      return NextResponse.json({ error: 'Data target tidak valid.' }, { status: 400 });
    }
    const newGoal: Goal = {
      id: `goal-${crypto.randomUUID()}`,
      title: body.title.trim(),
      targetAmount,
      currentAmount: 0,
      category: body.category || 'Target Impian',
      isMain: Boolean(body.isMain),
    };

    const updatedStats = await db.addGoalWithXp(user.id, newGoal);

    const updatedGoals = await db.getGoals(user.id);
    return NextResponse.json({ goal: newGoal, goals: updatedGoals, stats: updatedStats });
  } catch (error) {
    console.error('Failed to update goals:', error);
    return NextResponse.json({ error: 'Failed to update goals' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json({ error: 'Login diperlukan.' }, { status: 401 });
    }
    const body = await request.json();
    const { id, title, targetAmount, currentAmount, category } = body;
    const target = Number(targetAmount);
    const current = Number(currentAmount || 0);
    if (typeof id !== 'string' || typeof title !== 'string' || !title.trim() ||
        !Number.isSafeInteger(target) || target <= 0 ||
        !Number.isSafeInteger(current) || current < 0) {
      return NextResponse.json({ error: 'Data target tidak valid.' }, { status: 400 });
    }

    const updatedGoal: Goal = {
      id,
      title: title.trim(),
      targetAmount: target,
      currentAmount: current,
      category: category || 'Target Impian',
    };

    await db.updateGoal(user.id, updatedGoal);
    const updatedGoals = await db.getGoals(user.id);
    return NextResponse.json({ goal: updatedGoal, goals: updatedGoals });
  } catch (error) {
    console.error('Failed to update goal:', error);
    return NextResponse.json({ error: 'Failed to update goal' }, { status: 500 });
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

    if (!id) {
      return NextResponse.json({ error: 'Goal ID is required' }, { status: 400 });
    }

    const success = await db.deleteGoal(user.id, id);
    const updatedGoals = await db.getGoals(user.id);
    return NextResponse.json({ success, goals: updatedGoals });
  } catch (error) {
    console.error('Failed to delete goal:', error);
    return NextResponse.json({ error: 'Failed to delete goal' }, { status: 500 });
  }
}


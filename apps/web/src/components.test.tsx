import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DataState } from './ui';
import { RoleBadge } from './shell/RoleBadge';
import { BranchSelect } from './shell/BranchSwitcher';
import { NotificationList } from './shell/NotificationBell';
import type { NotificationRow } from '@nkps/shared';

afterEach(cleanup);
const branches = [
  { id: 'b1', name: 'Bhubaneswar', code: 'B1' },
  { id: 'b2', name: 'Daspalla', code: 'B2' },
];

describe('RoleBadge', () => {
  it('shows super_admin as IT Admin', () => {
    render(<RoleBadge roleKey="super_admin" displayName="Super Admin" />);
    expect(screen.getByText('IT Admin')).toBeTruthy();
    expect(screen.queryByText('Super Admin')).toBeNull();
  });
});

describe('BranchSelect', () => {
  it('offers "All branches" only to people who may see them all', () => {
    const { rerender } = render(
      <BranchSelect branches={branches} value={null} canSeeAll onChange={() => {}} />,
    );
    expect(screen.getByRole('option', { name: 'All branches' })).toBeTruthy();
    rerender(<BranchSelect branches={branches} value="b1" canSeeAll={false} onChange={() => {}} />);
    expect(screen.queryByRole('option', { name: 'All branches' })).toBeNull();
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });
  it('shows just a name when the person has one branch', () => {
    render(<BranchSelect branches={[branches[0]!]} value="b1" canSeeAll={false} onChange={() => {}} />);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText('Bhubaneswar')).toBeTruthy();
  });
  it('reports the chosen branch', () => {
    const onChange = vi.fn();
    render(<BranchSelect branches={branches} value="b1" canSeeAll={false} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Branch'), { target: { value: 'b2' } });
    expect(onChange).toHaveBeenCalledWith('b2');
  });
});

describe('DataState', () => {
  it('shows loading, then an error with retry, then empty, then content', () => {
    const retry = vi.fn();
    const { rerender } = render(
      <DataState isLoading error={null}>
        content
      </DataState>,
    );
    expect(screen.getByRole('status').textContent).toContain('Loading');
    rerender(
      <DataState isLoading={false} error={{ code: '42501' }} onRetry={retry}>
        content
      </DataState>,
    );
    expect(screen.getByRole('alert').textContent).toBe('You’re not allowed to do that.');
    fireEvent.click(screen.getByText('Try again'));
    expect(retry).toHaveBeenCalled();
    rerender(
      <DataState isLoading={false} error={null} isEmpty emptyText="No staff yet.">
        content
      </DataState>,
    );
    expect(screen.getByText('No staff yet.')).toBeTruthy();
    rerender(
      <DataState isLoading={false} error={null}>
        content
      </DataState>,
    );
    expect(screen.getByText('content')).toBeTruthy();
  });
});

describe('NotificationList', () => {
  const n = (over: Partial<NotificationRow>): NotificationRow => ({
    id: '1',
    staff_id: 's',
    title: 'Test notification',
    body: 'Hello',
    link: null,
    channel: 'in_app',
    read_at: null,
    created_at: new Date().toISOString(),
    ...over,
  });
  it('marks unread items and opens one on click', () => {
    const onOpen = vi.fn();
    render(
      <NotificationList
        items={[n({}), n({ id: '2', title: 'Old', read_at: '2026-01-01T00:00:00Z' })]}
        onOpen={onOpen}
      />,
    );
    expect(screen.getAllByLabelText('Unread')).toHaveLength(1);
    fireEvent.click(screen.getByText('Test notification'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }));
  });
  it('says so when there is nothing', () => {
    render(<NotificationList items={[]} onOpen={() => {}} />);
    expect(screen.getByText('No notifications yet.')).toBeTruthy();
  });
  it('has loading and error states with a retry', () => {
    const retry = vi.fn();
    const { rerender } = render(<NotificationList items={[]} isLoading onOpen={() => {}} />);
    expect(screen.getByRole('status').textContent).toContain('Loading');
    rerender(
      <NotificationList
        items={[]}
        error={new TypeError('Failed to fetch')}
        onRetry={retry}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Can’t reach the server');
    fireEvent.click(screen.getByText('Try again'));
    expect(retry).toHaveBeenCalled();
  });
});

describe('Odia and Hindi text', () => {
  it('renders as given, without being altered', () => {
    render(<p>ସୁମିତ୍ରା ପଟ୍ଟନାୟକ / अनिता शर्मा</p>);
    expect(screen.getByText('ସୁମିତ୍ରା ପଟ୍ଟନାୟକ / अनिता शर्मा')).toBeTruthy();
  });
});

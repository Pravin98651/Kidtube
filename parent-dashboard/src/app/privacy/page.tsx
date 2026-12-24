'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '../../lib/api';

export default function PrivacyPolicy() {
  const [deleting, setDeleting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; type: 'success' | 'error' | '' }>({
    text: '',
    type: '',
  });
  const router = useRouter();

  const handleDeleteAllData = async () => {
    const confirmed = window.confirm(
      'Are you sure you want to permanently delete your account, all child profiles, approved channels, usage records, and watch history? This cannot be undone.'
    );
    if (!confirmed) return;

    setDeleting(true);
    setStatusMsg({ text: '', type: '' });
    try {
      await api.account.deleteAll();
      localStorage.removeItem('kidtube_token');
      localStorage.removeItem('kidtube_userId');
      setStatusMsg({ text: 'Your account and all child data have been deleted.', type: 'success' });
      setTimeout(() => router.push('/login'), 1200);
    } catch (err: any) {
      setStatusMsg({
        text: err?.message || 'Failed to delete account data. Please sign in and try again.',
        type: 'error',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <main className="min-h-screen p-8 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100">
      <div className="max-w-3xl mx-auto space-y-8 bg-white dark:bg-gray-800 p-8 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
        <header className="flex justify-between items-center pb-4 border-b border-gray-200 dark:border-gray-700">
          <h1 className="text-3xl font-bold text-blue-600 dark:text-blue-400">KidTube Privacy Policy</h1>
          <Link href="/" className="text-sm font-medium hover:underline">
            &larr; Back to Dashboard
          </Link>
        </header>

        <section className="space-y-4 text-gray-700 dark:text-gray-300">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">1. Information We Collect</h2>
          <p>
            KidTube is managed by parents. We store parent account email addresses, hashed device credentials, approved channel/video references, watch history, and daily screen-time usage strictly to provide parental controls and reporting.
          </p>

          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">2. Child Data Protection</h2>
          <p>
            Children do not create accounts or provide personal contact information. All child profiles, content rules, and viewing records are controlled exclusively by the authenticated parent account.
          </p>

          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">3. Data Deletion</h2>
          <p>
            Authenticated parents can permanently delete their account and all associated child profiles, subscriptions, watch history, hidden-video lists, and screen-time records directly below.
          </p>

          <div className="mt-8 p-4 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded-xl border border-red-200 dark:border-red-800">
            <p className="font-semibold mb-2">Delete Account &amp; All Data</p>
            <p className="text-sm mb-4">
              Clicking the button below permanently deletes your KidTube account, child profiles, subscriptions, usage logs, and watch history from our servers.
            </p>
            {statusMsg.text && (
              <p
                className={`text-sm font-medium mb-3 ${
                  statusMsg.type === 'error' ? 'text-red-600 dark:text-red-300' : 'text-green-700 dark:text-green-300'
                }`}
              >
                {statusMsg.text}
              </p>
            )}
            <button
              type="button"
              onClick={handleDeleteAllData}
              disabled={deleting}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-medium rounded-lg transition-colors"
            >
              {deleting ? 'Deleting...' : 'Delete All Data'}
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}

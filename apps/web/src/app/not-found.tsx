import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="auth-wrap">
      <div className="card panel">
        <h1 style={{ fontSize: 20 }}>Not found</h1>
        <p className="muted">This page does not exist or you do not have access to it.</p>
        <Link href="/">Back to the dashboard</Link>
      </div>
    </main>
  );
}

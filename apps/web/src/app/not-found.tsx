import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="auth-wrap">
      <div>
        <h1>見つかりません</h1>
        <p className="muted">このページは存在しないか、アクセスできません。</p>
        <Link href="/">ホームに戻る</Link>
      </div>
    </main>
  );
}

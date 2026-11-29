import { api } from '@/server/instance';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = (req: Request) => api.handle(req);
export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };

/** Legacy saarthee.nasneeraj.com → CoPlanner V2 landing (V1 retired). */
const V2_ORIGIN = 'https://saarthee.saaniya-software.com';

export default function middleware(request) {
  const host = (request.headers.get('host') || '').replace(/:\d+$/, '').toLowerCase();
  if (host !== 'saarthee.nasneeraj.com') {
    return;
  }

  const url = new URL(request.url);
  return Response.redirect(`${V2_ORIGIN}${url.pathname === '/' ? '/' : url.pathname}${url.search}`, 302);
}

export const config = {
  matcher: ['/:path*'],
};

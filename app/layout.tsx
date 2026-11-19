import type { Metadata } from 'next';
export const metadata: Metadata = {title:'Avela — Room to grow',description:'Thoughtful student support, one conversation at a time.'};
export default function Layout({children}:{children:React.ReactNode}) {return <html lang="en"><body>{children}</body></html>;}

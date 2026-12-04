import { notFound } from 'next/navigation';
import Hosting from './hosting';
export const dynamic = 'force-dynamic';
export default function HostingPage(){
    if(!process.env.PLURALLOG_DESKTOP_SECRET)notFound();
    return <Hosting/>;
}

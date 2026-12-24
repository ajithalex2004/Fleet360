import { redirect } from 'next/navigation';

export default function LegacyIncidentsAmbulanceRedirect() {
  redirect('/ambulance/calls');
}

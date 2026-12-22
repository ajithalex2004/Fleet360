import { redirect } from 'next/navigation';

/** Moved: the emergency call log is now the Ambulance Management module. */
export default function MovedAmbulanceCallLog() {
  redirect('/ambulance');
}

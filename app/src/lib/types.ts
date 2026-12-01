export type Classification = 'unclassified' | 'business' | 'private';

export interface LatLon { lat: number | null; lon: number | null }

export interface Trip {
  id: number;
  status: 'open' | 'closed';
  start_ts: string;
  end_ts: string | null;
  start: LatLon;
  end: LatLon;
  start_address: string | null;
  end_address: string | null;
  start_address_auto: string | null;
  end_address_auto: string | null;
  start_address_manual: string | null;
  end_address_manual: string | null;
  start_address_source: string | null;
  end_address_source: string | null;
  start_place: string | null;
  end_place: string | null;
  gps_distance_km: number;
  gap_distance_km: number;
  distance_km: number;
  duration_s: number;
  moving_s: number;
  avg_speed_kmh: number;
  max_speed_kmh: number;
  classification: Classification;
  purpose: string | null;
  customer: string | null;
  visit_address: string | null;
  contact: string | null;
  notes: string | null;
  driver: string | null;
  odometer_start: number | null;
  odometer_end: number | null;
  distance_km_override: number | null;
  revision: number;
  updated_at: string | null;
  route?: [number, number][] | null;
  route_preview?: [number, number][] | null;
  odometer_estimate?: { start: number | null; end: number | null; start_estimated: boolean; end_estimated: boolean } | null;
  /** Satt när resan ingår i en sammanslagen resa (visas då bara som del av den). */
  merged_into?: number | null;
  /** Sammanslagen resa: delarna och stoppen mellan dem. */
  parts?: { id: number; start_ts: string; end_ts: string; distance_km: number }[] | null;
  stops?: { start_ts: string; end_ts: string; lat: number; lon: number; address: string | null; place: string | null }[] | null;
  /** Sträckor utan GPS (t.ex. tunnel): [lat1, lon1, lat2, lon2]. */
  gaps?: [number, number, number, number][] | null;
}

export type TripEditable = Pick<Trip,
  'classification' | 'purpose' | 'customer' | 'visit_address' | 'contact' | 'notes' | 'driver' |
  'odometer_start' | 'odometer_end' | 'distance_km_override'> & {
  start_address: string | null; end_address: string | null;
};

export interface PeriodSummary {
  total_km: number; business_km: number; private_km: number; unclassified_km: number;
  trips: number; business_trips: number; private_trips: number; unclassified_trips: number;
}

export interface Summary extends PeriodSummary {
  year: number; month: number | null; unclassified_total: number;
  months?: ({ month: number } & PeriodSummary)[];
  odometer?: { year_start: number | null; year_end: number | null; odometer_km: number | null; gps_km: number; difference_km: number | null };
}

export interface OdometerReading {
  id: number; year: number; kind: 'year_start' | 'year_end' | 'other'; value_km: number;
  reading_date: string | null; note: string | null; revision: number;
  /** Satt för avläsningar som ännu bara finns i utkorgen. */
  op_id?: string;
}

export interface Vehicle { registration: string | null; description: string | null; default_driver: string | null; company: string | null; revision: number }

export interface Place {
  id: number; name: string; kind: string; address: string | null; lat: number; lon: number; radius_m: number;
  default_customer: string | null; default_purpose: string | null; default_contact: string | null; active: number;
}

export interface AuditEntry {
  id: number; ts: string; entity: string; entity_id: number; field: string;
  old_value: string | null; new_value: string | null; revision: number | null; reason: string | null;
}

export interface Status {
  logger: null | {
    running: boolean; age_s: number; has_fix: boolean; satellites: number | null; state: string;
    receiver?: 'ok' | 'starting' | 'no_receiver' | 'gpsd_down' | null;
    ttff?: { s: number; assisted: boolean; assist?: string[] | null; time_source?: string | null } | null; device?: { path: string; driver: string | null; rate_hz?: number | null; max_rate_hz?: number | null } | null;
    gps_time: string | null; position: { lat: number; lon: number; speed: number | null; ts: string } | null;
    current_trip: { id: number; start_ts: string; distance_m: number } | null;
  };
  last_backup: string | null; backup_count: number; disk_free_mb: number; disk_total_mb: number;
  db_size_mb: number; trip_count: number; point_count: number; last_power_loss: string | null;
  network?: NetworkInfo | null;
}

/** Bilenhetens nätväg (från netwatch på bilenheten). */
export interface NetworkInfo {
  via: 'bluetooth' | 'wifi' | 'ap' | 'none';
  internet: boolean | null;
  bt_connected: boolean;
  addresses: { iface: string; ip: string }[];
  stale: boolean;
}

export interface BtPanStatus {
  paired: { address: string; name: string; paired_at: string | null }[];
  window_open: boolean; window_left_s: number; error: string | null;
  network: NetworkInfo | null;
}

export type OpKind = 'trip_patch' | 'odometer' | 'vehicle' | 'place' | 'geocode' | 'merge' | 'unmerge';

export interface Op {
  op_id: string;
  kind: OpKind;
  created: string;
  trip_id?: number;
  base_revision?: number;
  payload: Record<string, any>;
  state: 'pending' | 'conflict' | 'failed';
  error?: string;
  conflict?: { fields: string[]; current: Trip };
  attempts: number;
}

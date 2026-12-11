// CI fixture only. Installation requires the existing guarded disposable
// harness. All names and operations in this function are fixed.
export const CI_OUTBOX_RESTRICTED_DELIVERY_SQL = `
CREATE FUNCTION ci_audio_outbox.deliver_restricted(p_generation bigint,p_limit integer)
RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $ci_delivery$
DECLARE
  state record;
  event record;
  recipient uuid;
  recipients uuid[];
  notice_id text;
  notice record;
  delivered text[] := ARRAY[]::text[];
  affected integer;
BEGIN
  IF p_generation IS NULL OR p_generation < 1 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid delivery bounds' USING ERRCODE = '22023';
  END IF;
  SELECT a.mode,a.generation INTO state
  FROM ci_audio_outbox.activation a WHERE a.singleton=true FOR SHARE;
  IF NOT FOUND OR state.mode <> 'OUTBOX' OR state.generation <> p_generation THEN
    RETURN delivered;
  END IF;
  SELECT array_agg(u.id ORDER BY u.id) INTO recipients
  FROM (SELECT p.id FROM public.user_profiles p WHERE lower(p.role)='admin' ORDER BY p.id LIMIT 101) u;
  IF coalesce(cardinality(recipients),0)=0 THEN RETURN delivered; END IF;
  IF cardinality(recipients)>100 THEN RAISE EXCEPTION 'Recipient budget exceeded'; END IF;
  FOR event IN
    SELECT e.event_id FROM ci_audio_outbox.events e
    WHERE e.delivered_at IS NULL ORDER BY e.event_id FOR UPDATE SKIP LOCKED LIMIT p_limit
  LOOP
    FOREACH recipient IN ARRAY recipients LOOP
      -- These three components are fixed ASCII, UUID and positive bigint;
      -- compact JSON matches notificationEventRow for this CI namespace.
      notice_id := encode(sha256(convert_to(format(
        '["notification-event-v1","%s","ci.roleplay.audio.outbox.v1:%s:%s"]',
        lower(recipient::text),current_database(),event.event_id::text
      ),'UTF8')),'hex');
      INSERT INTO public.notifications(id,user_id,title,message,category,type,link)
      VALUES(notice_id,recipient,'Procesamiento de audio fallido',
        'Una conversión agotó sus intentos. Revisa los trabajos fallidos en la cola de audio.',
        'roleplay','error','/admin/roleplay-audio-jobs')
      ON CONFLICT(id) DO NOTHING;
      SELECT n.user_id,n.title,n.message,n.category,n.type,n.link INTO notice
      FROM public.notifications n WHERE n.id=notice_id;
      IF NOT FOUND OR notice.user_id IS DISTINCT FROM recipient
        OR notice.title IS DISTINCT FROM 'Procesamiento de audio fallido'
        OR notice.message IS DISTINCT FROM 'Una conversión agotó sus intentos. Revisa los trabajos fallidos en la cola de audio.'
        OR notice.category IS DISTINCT FROM 'roleplay'
        OR notice.type IS DISTINCT FROM 'error'
        OR notice.link IS DISTINCT FROM '/admin/roleplay-audio-jobs' THEN
        RAISE EXCEPTION 'Notification identity mismatch';
      END IF;
    END LOOP;
    UPDATE ci_audio_outbox.events e SET delivered_at=clock_timestamp()
    WHERE e.event_id=event.event_id AND e.delivered_at IS NULL;
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected<>1 THEN RAISE EXCEPTION 'Acknowledgement mismatch'; END IF;
    delivered := array_append(delivered,event.event_id::text);
  END LOOP;
  RETURN delivered;
END;
$ci_delivery$;
REVOKE ALL ON FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) FROM PUBLIC;
`;

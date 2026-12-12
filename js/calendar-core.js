// Calendar Core Module - Handles calendar data parsing, iCal processing, and event data management
class CalendarCore {
    constructor() {
        this.eventsData = null;
        this.allEvents = [];
        this.locationCache = new Map();
        this.calendarTimezone = null; // Store calendar's default timezone
        this.timezoneData = null; // Store detailed timezone information
        
        // Day name arrays for consistent formatting
        this.dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        this.dayAbbrevs = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        
        logger.componentInit('CALENDAR', 'Calendar core initialized');
    }

    getEventSchema() {
        if (typeof EventSchema === 'undefined' || !EventSchema) {
            throw new Error('EventSchema is required before CalendarCore initialization');
        }
        return EventSchema;
    }

    // Parse iCal data and extract events
    parseICalData(icalText) {
        logger.time('CALENDAR', 'iCal parsing');
        logger.info('CALENDAR', 'Starting iCal parsing', {
            textLength: icalText.length
        });
        
        // Log the beginning of the calendar file for debugging
        const filePreview = icalText.substring(0, 500);
        logger.debug('CALENDAR', 'Calendar file preview (first 500 chars):', {
            preview: filePreview,
            totalLength: icalText.length
        });
        
        // Log calendar metadata
        const calendarNameMatch = icalText.match(/X-WR-CALNAME:(.+)/);
        const calendarTimezoneMatch = icalText.match(/X-WR-TIMEZONE:(.+)/);
        const versionMatch = icalText.match(/VERSION:(.+)/);
        
        if (calendarNameMatch || calendarTimezoneMatch || versionMatch) {
            logger.info('CALENDAR', 'Calendar metadata found', {
                calendarName: calendarNameMatch ? calendarNameMatch[1].trim() : 'Not specified',
                timezone: calendarTimezoneMatch ? calendarTimezoneMatch[1].trim() : 'Not specified',
                version: versionMatch ? versionMatch[1].trim() : 'Not specified'
            });
            
            // Store the calendar's default timezone
            if (calendarTimezoneMatch) {
                this.calendarTimezone = calendarTimezoneMatch[1].trim();
            }
        }
        
        // Extract and parse VTIMEZONE data
        this.timezoneData = this.parseVTimezone(icalText);
        if (this.timezoneData) {
            logger.info('CALENDAR', 'Timezone data extracted', {
                tzid: this.timezoneData.tzid,
                hasDaylight: !!this.timezoneData.daylight,
                hasStandard: !!this.timezoneData.standard
            });
        }
        
        const events = [];
        const lines = icalText.split('\n');
        let currentEvent = null;
        let inEvent = false;
        let eventCount = 0;
        let invalidLines = [];
        
        logger.debug('CALENDAR', `Processing ${lines.length} lines from calendar file`);
        
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            
            // Handle line continuation (RFC 5545 - lines starting with space or tab)
            while (i + 1 < lines.length && (lines[i + 1].startsWith(' ') || lines[i + 1].startsWith('\t'))) {
                i++;
                // Remove leading space/tab and trailing \r from continuation line
                const continuationLine = lines[i].substring(1).replace(/\r$/, '');
                line += continuationLine;
            }
            
            // Remove trailing \r if present
            line = line.replace(/\r$/, '');
            
            if (line === 'BEGIN:VEVENT') {
                inEvent = true;
                currentEvent = {};
                eventCount++;
                logger.debug('CALENDAR', `Starting to parse event #${eventCount}`);
            } else if (line === 'END:VEVENT' && currentEvent) {
                if (currentEvent.title) {
                    logger.debug('CALENDAR', `Processing event: ${currentEvent.title}`, {
                        eventNumber: eventCount,
                        hasDescription: !!currentEvent.description,
                        hasLocation: !!currentEvent.location,
                        hasStart: !!currentEvent.start,
                        hasEnd: !!currentEvent.end,
                        hasRecurrence: !!currentEvent.recurrence
                    });
                    
                    const eventData = this.parseEventData(currentEvent);

                    if (eventData && this.isHiddenForBearReview(eventData.bearReview)) {
                        logger.info('CALENDAR', `Hiding event flagged for bear review: ${eventData.name}`, {
                            bearReview: eventData.bearReview
                        });
                    } else if (eventData) {
                        events.push(eventData);
                        logger.debug('CALENDAR', `✅ Successfully parsed event: ${eventData.name}`, {
                            eventType: eventData.eventType,
                            day: eventData.day,
                            time: eventData.time,
                            venue: eventData.bar,
                            recurring: eventData.recurring
                        });
                        
                    } else {
                        logger.warn('CALENDAR', `❌ Failed to parse event: ${currentEvent.title}`, {
                            eventNumber: eventCount,
                            rawEvent: currentEvent
                        });
                    }
                } else {
                    logger.warn('CALENDAR', `❌ Event #${eventCount} has no title, skipping`, {
                        rawEvent: currentEvent
                    });
                }
                currentEvent = null;
                inEvent = false;
            } else if (inEvent && currentEvent) {
                const parsed = this.parseEventLine(line, currentEvent);
                if (!parsed && line.trim() !== '') {
                    invalidLines.push({ line, eventNumber: eventCount });
                }
            }
        }
        
        // Log any lines that couldn't be parsed
        if (invalidLines.length > 0) {
            logger.warn('CALENDAR', `Found ${invalidLines.length} unparseable lines`, {
                sampleInvalidLines: invalidLines.slice(0, 5), // Show first 5 invalid lines
                totalInvalidLines: invalidLines.length
            });
        }
        
        logger.timeEnd('CALENDAR', 'iCal parsing');
        logger.info('CALENDAR', `📊 Parsing complete. Found ${eventCount} total events, ${events.length} with valid data`, {
            successRate: `${Math.round((events.length / eventCount) * 100)}%`,
            invalidLinesCount: invalidLines.length,
            averageEventDataPoints: events.length > 0 ? Math.round(events.reduce((acc, event) => {
                let points = 0;
                if (event.name) points++;
                if (event.time) points++;
                if (event.bar) points++;
                if (event.cover) points++;
                if (event.tea) points++;
                if (event.coordinates) points++;
                if (event.links) points++;
                return acc + points;
            }, 0) / events.length) : 0
        });
        
        logger.info('CALENDAR', `📊 Event parsing complete. Found ${events.length} events`, {
            eventCount: events.length
        });
        
        return events;
    }


    // Parse VTIMEZONE data from iCal text
    parseVTimezone(icalText) {
        const vtimezoneMatch = icalText.match(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/);
        if (!vtimezoneMatch) {
            logger.debug('CALENDAR', 'No VTIMEZONE data found in calendar');
            return null;
        }
        
        const vtimezoneText = vtimezoneMatch[0];
        const timezoneData = {
            tzid: null,
            location: null,
            daylight: null,
            standard: null
        };
        
        // Extract TZID
        const tzidMatch = vtimezoneText.match(/TZID:(.+)/);
        if (tzidMatch) {
            timezoneData.tzid = tzidMatch[1].trim();
        }
        
        // Extract X-LIC-LOCATION
        const locationMatch = vtimezoneText.match(/X-LIC-LOCATION:(.+)/);
        if (locationMatch) {
            timezoneData.location = locationMatch[1].trim();
        }
        
        // Extract DAYLIGHT section
        const daylightMatch = vtimezoneText.match(/BEGIN:DAYLIGHT[\s\S]*?END:DAYLIGHT/);
        if (daylightMatch) {
            timezoneData.daylight = this.parseTimezoneSection(daylightMatch[0]);
        }
        
        // Extract STANDARD section
        const standardMatch = vtimezoneText.match(/BEGIN:STANDARD[\s\S]*?END:STANDARD/);
        if (standardMatch) {
            timezoneData.standard = this.parseTimezoneSection(standardMatch[0]);
        }
        
        return timezoneData;
    }
    
    // Parse individual timezone section (DAYLIGHT or STANDARD)
    parseTimezoneSection(sectionText) {
        const section = {};
        
        // Extract timezone offset from
        const offsetFromMatch = sectionText.match(/TZOFFSETFROM:(.+)/);
        if (offsetFromMatch) {
            section.offsetFrom = offsetFromMatch[1].trim();
        }
        
        // Extract timezone offset to
        const offsetToMatch = sectionText.match(/TZOFFSETTO:(.+)/);
        if (offsetToMatch) {
            section.offsetTo = offsetToMatch[1].trim();
        }
        
        // Extract timezone name
        const nameMatch = sectionText.match(/TZNAME:(.+)/);
        if (nameMatch) {
            section.name = nameMatch[1].trim();
        }
        
        // Extract start date
        const startMatch = sectionText.match(/DTSTART(?:;[^:]+)?:(.+)/);
        if (startMatch) {
            section.dtstart = startMatch[1].trim();
        }
        
        // Extract recurrence rule
        const rruleMatch = sectionText.match(/RRULE:(.+)/);
        if (rruleMatch) {
            section.rrule = rruleMatch[1].trim();
        }
        
        return section;
    }

    parseEventLine(line, currentEvent) {
        let parsed = true;
        
        if (line.startsWith('SUMMARY:')) {
            currentEvent.title = line.substring(8).replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\:/g, ':');
        } else if (line.startsWith('DESCRIPTION:')) {
            currentEvent.description = line.substring(12).replace(/\\n/g, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\:/g, ':');
        } else if (line.startsWith('LOCATION:')) {
            currentEvent.location = line.substring(9).replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\:/g, ':');
        } else if (line.startsWith('URL:')) {
            currentEvent.url = line.substring(4).trim();
        } else if (line.startsWith('DTSTART')) {
            // Handle DTSTART with potential timezone information
            // Examples: DTSTART:20240315T190000Z or DTSTART;TZID=America/New_York:20240315T190000
            if (line.includes(';TZID=')) {
                // Has timezone parameter
                const match = line.match(/DTSTART;TZID=([^:]+):(.+)/);
                if (match) {
                    currentEvent.startTimezone = match[1];
                    currentEvent.start = this.parseICalDate(`TZID=${match[1]}:${match[2]}`);
                }
            } else {
                // No timezone parameter
                const dateMatch = line.match(/DTSTART(?:;[^:]+)?:(.+)/);
                if (dateMatch) {
                    currentEvent.start = this.parseICalDate(dateMatch[1]);
                }
            }
        } else if (line.startsWith('DTEND')) {
            // Handle DTEND with potential timezone information
            if (line.includes(';TZID=')) {
                // Has timezone parameter
                const match = line.match(/DTEND;TZID=([^:]+):(.+)/);
                if (match) {
                    currentEvent.endTimezone = match[1];
                    currentEvent.end = this.parseICalDate(`TZID=${match[1]}:${match[2]}`);
                }
            } else {
                // No timezone parameter
                const dateMatch = line.match(/DTEND(?:;[^:]+)?:(.+)/);
                if (dateMatch) {
                    currentEvent.end = this.parseICalDate(dateMatch[1]);
                }
            }
        } else if (line.startsWith('RRULE:')) {
            currentEvent.recurrence = line.substring(6);
        } else if (line.startsWith('UID:')) {
            currentEvent.uid = line.substring(4).trim();
            parsed = true;
        } else if (line.startsWith('RECURRENCE-ID')) {
            // Handle RECURRENCE-ID with potential timezone information
            if (line.includes(';TZID=')) {
                const match = line.match(/RECURRENCE-ID;TZID=([^:]+):(.+)/);
                if (match) {
                    currentEvent.recurrenceIdTimezone = match[1];
                    currentEvent.recurrenceId = this.parseICalDate(`TZID=${match[1]}:${match[2]}`);
                }
            } else {
                const dateMatch = line.match(/RECURRENCE-ID(?:;[^:]+)?:(.+)/);
                if (dateMatch) {
                    currentEvent.recurrenceId = this.parseICalDate(dateMatch[1]);
                }
            }
            parsed = true;
        } else if (line.startsWith('SEQUENCE:')) {
            const rawValue = line.substring(9).trim();
            const parsedSeq = parseInt(rawValue, 10);
            currentEvent.sequence = Number.isFinite(parsedSeq) ? parsedSeq : null;
            parsed = true;
        } else if (line.startsWith('DTSTAMP:') || line.startsWith('CREATED:') || 
                   line.startsWith('LAST-MODIFIED:') || line.startsWith('STATUS:') || 
                   line.startsWith('TRANSP:') || line.startsWith('ORGANIZER:') || line.startsWith('ATTENDEE:') ||
                   line.startsWith('CLASS:') || line.startsWith('PRIORITY:') || line.startsWith('CATEGORIES:') ||
                   line.startsWith('COMMENT:') || line.startsWith('CONTACT:') || line.startsWith('REQUEST-STATUS:') ||
                   line.startsWith('RELATED-TO:') || line.startsWith('RESOURCES:') || line.startsWith('RDATE:') ||
                   line.startsWith('EXDATE:') || line.startsWith('EXRULE:') || line.startsWith('ATTACH:') ||
                   line.startsWith('ALARM:') || line.startsWith('VALARM:') || line.startsWith('FREEBUSY:') ||
                   line.startsWith('DURATION:') || line.startsWith('TZID:') || line.startsWith('TZOFFSETFROM:') ||
                   line.startsWith('TZOFFSETTO:') || line.startsWith('TZNAME:') || line.startsWith('DTSTART:') ||
                   line.startsWith('FREQ:') || line.startsWith('UNTIL:') || line.startsWith('COUNT:') ||
                   line.startsWith('INTERVAL:') || line.startsWith('BYSECOND:') || line.startsWith('BYMINUTE:') ||
                   line.startsWith('BYHOUR:') || line.startsWith('BYDAY:') || line.startsWith('BYMONTHDAY:') ||
                   line.startsWith('BYYEARDAY:') || line.startsWith('BYWEEKNO:') || line.startsWith('BYMONTH:') ||
                   line.startsWith('BYSETPOS:') || line.startsWith('WKST:') || line.startsWith('X-') || line.trim() === '') {
            // These are known iCalendar properties that we don't need to parse but are valid
            parsed = true;
        } else {
            parsed = false;
        }
        
        return parsed;
    }

    // Parse individual event data
    // Events the scraper's bear-check cascade flagged for review (bearReview
    // starting "unlikely"/"unsure") stay off the website until a human edits
    // the flag (e.g. to "confirmed") or removes it.
    isHiddenForBearReview(bearReview) {
        if (typeof bearReview !== 'string') return false;
        return /^(unlikely|unsure)/i.test(bearReview.trim());
    }

    parseEventData(calendarEvent) {
        try {
            const eventData = {
                name: calendarEvent.title,
                day: this.getDayFromDate(calendarEvent.start),
                time: this.getTimeRange(calendarEvent.start, calendarEvent.end),
                eventType: this.getEventType(calendarEvent.recurrence),
                recurring: !!calendarEvent.recurrence,
                recurrence: calendarEvent.recurrence,
                coordinates: calendarEvent.location,
                startDate: calendarEvent.start,
                endDate: calendarEvent.end,
                unprocessedDescription: calendarEvent.description || null, // Store raw description for debugging
                // Store timezone information if available (for debugging)
                startTimezone: calendarEvent.startTimezone || null,
                endTimezone: calendarEvent.endTimezone || null,
                // Store calendar default timezone as fallback
                calendarTimezone: this.calendarTimezone || null,
                // Store whether the original time was in UTC format (for debugging)
                wasUTC: calendarEvent.start?._wasUTC || false,
                // Store source/effective UID and recurrence ID for event merging
                sourceUid: calendarEvent.uid || null,
                uid: calendarEvent.uid || null,
                recurrenceId: calendarEvent.recurrenceId || null,
                recurrenceIdTimezone: calendarEvent.recurrenceIdTimezone || null,
                sequence: calendarEvent.sequence ?? null,
                // Mark override identity style for downstream edit/delete rules.
                overrideIdentityType: calendarEvent.recurrenceId ? 'legacy' : null
            };
            


            // Parse description for additional data
            if (calendarEvent.description) {
                logger.debug('CALENDAR', 'Processing event description', {
                    eventName: eventData.name,
                    descriptionLength: calendarEvent.description.length,
                    descriptionPreview: calendarEvent.description.substring(0, 100) + '...'
                });
                const additionalData = this.parseKeyValueDescription(calendarEvent.description);
                if (additionalData) {
                    eventData.bar = additionalData.bar;
                    if (additionalData.cover) {
                        eventData.cover = additionalData.cover;
                    }
                    if (additionalData.image) {
                        eventData.image = additionalData.image;
                    }
                    // Orientation slots. parseKeyValueDescription lower-cases
                    // the notes key before canonicalizing, so an un-aliased
                    // "imageVertical:" arrives here as "imagevertical" —
                    // both spellings are read so this works whether or not the
                    // schema has aliases for them yet.
                    const imageVertical = additionalData.imageVertical || additionalData.imagevertical;
                    if (imageVertical) {
                        eventData.imageVertical = imageVertical;
                    }
                    const imageHorizontal = additionalData.imageHorizontal || additionalData.imagehorizontal;
                    if (imageHorizontal) {
                        eventData.imageHorizontal = imageHorizontal;
                    }
                    if (additionalData.favicon) {
                        eventData.favicon = additionalData.favicon;
                    }
                    eventData.tea = additionalData.tea || additionalData.description;
                    // A single night that states its family's cadence
                    // (scraper notes `cadence:` on feed-expanded repeats):
                    // wears the series badge without being a series.
                    eventData.cadence = additionalData.cadence || null;
                    eventData.address = additionalData.address || null;
                    eventData.website = additionalData.website;
                    eventData.instagram = additionalData.instagram;
                    eventData.facebook = additionalData.facebook;
                    eventData.gmaps = additionalData.gmaps;
                    eventData.ticketUrl = additionalData.ticketUrl;
                    eventData.shortName = additionalData.shortName;
                    eventData.shorterName = additionalData.shorterName;
                    eventData.bearReview = additionalData.bearReview || null;
                    // tags: "leather, bear-crowd" → ['bear-crowd', 'leather'].
                    // Derived tags (bear-run) are added at load from the
                    // festival windows — see dynamic-calendar-loader
                    // applyDerivedEventTags — never read from the record.
                    const tagSchema = this.getEventSchema();
                    eventData.tags = tagSchema && typeof tagSchema.normalizeEventTags === 'function'
                        ? tagSchema.normalizeEventTags(additionalData.tags)
                        : [];
                    eventData.links = this.parseLinks(additionalData);
                    
                    if (additionalData.type || additionalData.eventType) {
                        eventData.eventType = additionalData.type || additionalData.eventType;
                    }

                    const customOverrideUid = typeof additionalData.overrideUid === 'string'
                        ? additionalData.overrideUid.trim()
                        : '';
                    const customOverrideRecurrenceId = typeof additionalData.overrideRecurrenceId === 'string'
                        ? additionalData.overrideRecurrenceId.trim()
                        : '';

                    if (customOverrideUid || customOverrideRecurrenceId) {
                        if (!customOverrideUid || !customOverrideRecurrenceId) {
                            throw new Error('Custom override metadata requires both "override uid" and "override recurrence id"');
                        }

                        const parsedOverrideRecurrence = this.parseCustomOverrideRecurrenceId(customOverrideRecurrenceId);
                        if (!parsedOverrideRecurrence) {
                            throw new Error(`Invalid custom override recurrence id: ${customOverrideRecurrenceId}`);
                        }

                        eventData.uid = customOverrideUid;
                        eventData.recurrenceId = parsedOverrideRecurrence.recurrenceId;
                        eventData.recurrenceIdTimezone = parsedOverrideRecurrence.recurrenceIdTimezone || null;
                        eventData.recurring = false;
                        eventData.recurrence = null;
                        eventData.eventType = 'routine';
                        eventData.overrideIdentityType = 'custom';

                        logger.info('CALENDAR', 'Applied custom description override identity', {
                            eventName: eventData.name,
                            sourceUid: eventData.sourceUid,
                            overrideUid: eventData.uid,
                            overrideRecurrenceId: eventData.recurrenceId,
                            overrideRecurrenceIdTimezone: eventData.recurrenceIdTimezone
                        });
                    }
                }
            }
            
            // Prefer native URL field over notes-parsed website
            eventData.website = calendarEvent.url || eventData.website || null;

            // Parse coordinates
            if (calendarEvent.location) {
                const latlong = calendarEvent.location.split(",");
                eventData.coordinates = { 
                    lat: parseFloat(latlong[0]?.trim()), 
                    lng: parseFloat(latlong[1]?.trim()) 
                };
            }

            eventData.slug = this.generateSlug(eventData.name, calendarEvent.uid);

            // Log timezone usage for debugging
            if (eventData.startTimezone || eventData.calendarTimezone) {
                logger.debug('CALENDAR', 'Event timezone information', {
                    eventName: eventData.name,
                    eventTimezone: eventData.startTimezone,
                    calendarDefaultTimezone: eventData.calendarTimezone,
                    usingTimezone: eventData.startTimezone || eventData.calendarTimezone
                });
            }

            return eventData;
        } catch (error) {
            logger.componentError('CALENDAR', 'Failed to parse event data', error);
            return null;
        }
    }

    parseCustomOverrideRecurrenceId(rawRecurrenceId) {
        if (!rawRecurrenceId || typeof rawRecurrenceId !== 'string') {
            return null;
        }

        const trimmedValue = rawRecurrenceId.trim();
        if (!trimmedValue) {
            return null;
        }

        const withTimezoneMatch = trimmedValue.match(/^TZID=([^:]+):(\d{8}(?:T\d{4,6}Z?)?)$/);
        if (withTimezoneMatch) {
            const recurrenceIdTimezone = withTimezoneMatch[1].trim();
            const recurrenceIdValue = withTimezoneMatch[2];
            const recurrenceId = this.parseICalDate(`TZID=${recurrenceIdTimezone}:${recurrenceIdValue}`);
            return {
                recurrenceId,
                recurrenceIdTimezone
            };
        }

        const withoutTimezoneMatch = trimmedValue.match(/^(\d{8}(?:T\d{4,6}Z?)?)$/);
        if (!withoutTimezoneMatch) {
            return null;
        }

        return {
            recurrenceId: this.parseICalDate(withoutTimezoneMatch[1]),
            recurrenceIdTimezone: null
        };
    }

    // ============================================================================
    // ESCAPE CHARACTER UTILITIES - Handle escaped colons in text
    // ============================================================================
    // 
    // Problem: Time formats like "Doors open at 9:00" were being parsed as metadata
    // Solution: Use backslash (\) to escape colons that should not be treated as separators
    // 
    // Examples:
    //   "Doors open at 9\:00 PM"     -> Not parsed as metadata (colon is escaped)
    //   "venue: The Bear Den"         -> Parsed as metadata (single-word key)
    //   "doors open at 9: 00"         -> Not parsed as metadata (multi-word key rejected)
    //   "description: Show at 8\:30"  -> Parsed as metadata, value = "Show at 8:30"
    // 
    // Escape Rules:
    //   \: -> :     (escaped colon becomes literal colon)
    //   \\ -> \     (escaped backslash becomes literal backslash)
    //   
    // Key Validation:
    //   - Must be single word (no spaces)
    //   - Must start with letter
    //   - Must be 2-20 characters long
    //   - Must be alphanumeric only
    // ============================================================================
    
    // Find first unescaped occurrence of a character in text
    findUnescaped(text, char, startIndex = 0) {
        const schema = this.getEventSchema();
        if (typeof schema.findUnescaped !== 'function') {
            throw new Error('EventSchema.findUnescaped is required');
        }
        return schema.findUnescaped(text, char, startIndex);
    }
    
    // Remove escape characters from text
    unescapeText(text) {
        const schema = this.getEventSchema();
        if (typeof schema.unescapeText !== 'function') {
            throw new Error('EventSchema.unescapeText is required');
        }
        return schema.unescapeText(text);
    }
    
    // Check if a key is valid for metadata (words with spaces allowed, reasonable length)
    isValidMetadataKey(key) {
        const schema = this.getEventSchema();
        if (typeof schema.isValidMetadataKey !== 'function') {
            throw new Error('EventSchema.isValidMetadataKey is required');
        }
        return schema.isValidMetadataKey(key);
    }

    // Parse description for key-value pairs
    parseKeyValueDescription(description) {
        const data = {};
        const schema = this.getEventSchema();

        // Clean up any remaining carriage returns that might interfere with parsing
        const carriageReturnCount = (description.match(/\r/g) || []).length;
        if (carriageReturnCount > 0) {
            logger.debug('CALENDAR', 'Removing carriage returns from description', {
                count: carriageReturnCount,
                sampleBefore: description.substring(0, 100).replace(/\r/g, '\\r').replace(/\n/g, '\\n')
            });
        }
        let textBlock = description.replace(/\r/g, '');
        
        // First, handle HTML content - extract URLs from anchor tags and convert to plain text
        if (textBlock.includes("<a href=") || textBlock.includes("<br>")) {
            // Extract URLs from anchor tags before converting to plain text
            const linkMatches = textBlock.match(/<a\s+href=["']([^"']+)["'][^>]*>([^<]+)<\/a>/gi);
            if (linkMatches) {
                linkMatches.forEach(linkMatch => {
                    const urlMatch = linkMatch.match(/href=["']([^"']+)["']/);
                    if (urlMatch) {
                        const url = urlMatch[1];
                        // Replace the HTML anchor tag with just the URL
                        textBlock = textBlock.replace(linkMatch, url);
                    }
                });
            }
            
            // Convert HTML breaks to newlines
            textBlock = textBlock.replace(/<br\s?\/?>(?=\s*\n?)/gi, "\n");
            
            // Remove any remaining HTML tags - use DOM when available, else regex fallback
            if (typeof document !== 'undefined' && document.createElement) {
                const tempDiv = document.createElement('div');
                tempDiv.innerHTML = textBlock;
                textBlock = tempDiv.textContent || tempDiv.innerText || '';
            } else {
                // Basic fallback: strip tags
                textBlock = textBlock.replace(/<[^>]+>/g, '');
            }
        }
        
        // Replace escaped newlines with actual newlines
        textBlock = textBlock.replace(/\\n/g, "\n");
        
        const lines = textBlock.split("\n");
        
        logger.debug('CALENDAR', 'Parsing event description', {
            originalLength: description.length,
            processedLength: textBlock.length,
            linesCount: lines.length,
            containsHTML: description.includes('<'),
            extractedLines: lines.slice(0, 3) // Show first 3 lines for debugging
        });
        
        for (let line of lines) {
            line = line.trim();
            if (!line) continue;
            
            
            // Use escape-aware parsing to find the first unescaped colon
            const colonIndex = this.findUnescaped(line, ':');
            
            if (colonIndex > 0) {
                // Extract key and value, then unescape them
                const rawKey = line.substring(0, colonIndex).trim();
                const rawValue = line.substring(colonIndex + 1).trim();
                
                const unescapedKey = this.unescapeText(rawKey);
                const unescapedValue = this.unescapeText(rawValue);
                
                // Only process if it's a valid metadata key
                if (this.isValidMetadataKey(unescapedKey)) {
                    const key = unescapedKey.toLowerCase();
                    const value = unescapedValue;
                    if (typeof schema.canonicalizeEventKey !== 'function') {
                        throw new Error('EventSchema.canonicalizeEventKey is required');
                    }
                    const mappedKey = schema.canonicalizeEventKey(key, { context: 'notes' });
                    
                    
                    // Additional validation for URLs
                    // Both casings of the orientation slots are listed: `key`
                    // is already lower-cased above, so an un-aliased
                    // "imageVertical" canonicalizes to "imagevertical".
                    if (['website', 'instagram', 'facebook', 'gmaps', 'image', 'favicon', 'ticketUrl',
                         'imageVertical', 'imagevertical', 'imageHorizontal', 'imagehorizontal'].includes(mappedKey)) {
                        // Ensure we have a valid URL
                        if (value.startsWith('http://') || value.startsWith('https://')) {
                            data[mappedKey] = value;
                            logger.debug('CALENDAR', `Extracted ${mappedKey} URL: ${value}`);
                        } else {
                            logger.warn('CALENDAR', `Invalid URL format for ${mappedKey}: ${value}`);
                        }
                    } else {
                        if (mappedKey === 'description') {
                            data.tea = value;
                        } else {
                            data[mappedKey] = value;
                        }
                        logger.debug('CALENDAR', `Extracted metadata: ${mappedKey} = ${value}`);
                    }
                } else {
                    // Invalid key - this line is not treated as metadata
                    logger.debug('CALENDAR', `Ignored invalid metadata key: "${unescapedKey}" in line: "${line}"`);
                }
            } else {
                // No unescaped colon found - this is not a metadata line
                logger.debug('CALENDAR', `No unescaped colon found in line: "${line}"`);
            }
        }
        
        logger.debug('CALENDAR', 'Description parsing complete', {
            extractedKeys: Object.keys(data),
            hasWebsite: !!data.website,
            hasInstagram: !!data.instagram,
            hasFacebook: !!data.facebook,
            hasGmaps: !!data.gmaps,
            hasTicketUrl: !!data.ticketUrl,
        });
        
        return Object.keys(data).length > 0 ? data : null;
    }

    // Parse links from event data
    parseLinks(data) {
        const links = [];
        
        if (data.website) {
            links.push({ type: 'website', url: data.website, label: '🌐 Website' });
        }
        if (data.instagram) {
            links.push({ type: 'instagram', url: data.instagram, label: '📷 Instagram' });
        }
        if (data.facebook) {
            links.push({ type: 'facebook', url: data.facebook, label: '📘 Facebook' });
        }
        if (data.gmaps) {
            links.push({ type: 'gmaps', url: data.gmaps, label: '🗺️ Google Maps' });
        }
        if (data.ticketUrl) {
            links.push({ type: 'tickets', url: data.ticketUrl, label: '🎫 Tickets' });
        }
        
        return links.length > 0 ? links : null;
    }

    // Generate URL slug from event name and UID
    generateSlug(name, uid = null) {
        const baseSlug = name.toLowerCase()
            .replace(/[^a-z0-9\s-]/g, '')
            .replace(/\s+/g, '-')
            .replace(/-+/g, '-')
            .trim();
        
        // Add UID hash suffix to ensure uniqueness for events with same name
        if (uid) {
            // Create a short hash from the UID for clean URLs
            const uidHash = this.hashUID(uid);
            return `${baseSlug}-${uidHash}`;
        }
        
        return baseSlug;
    }

    // Create a short hash from UID for clean URLs
    hashUID(uid) {
        // Simple hash function that creates a consistent 8-character hash
        let hash = 0;
        for (let i = 0; i < uid.length; i++) {
            const char = uid.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash = hash & hash; // Convert to 32-bit integer
        }
        // Convert to positive hex string and take first 8 characters
        return Math.abs(hash).toString(16).padStart(8, '0').slice(0, 8);
    }

    // Date and time utility methods
    getDayFromDate(date) {
        if (!date) return 'TBD';
        const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        return days[date.getDay()];
    }

    getTimeRange(startDate, endDate) {
        if (!startDate) return 'TBD';
        
        const formatTime = (date) => {
            const hours = date.getHours();
            const minutes = date.getMinutes();
            const ampm = hours >= 12 ? 'PM' : 'AM';
            const displayHours = hours % 12 || 12;
            const displayMinutes = minutes > 0 ? `:${minutes.toString().padStart(2, '0')}` : '';
            return `${displayHours}${displayMinutes}${ampm}`;
        };
        
        const startTime = formatTime(startDate);
        
        if (endDate) {
            // An end equal to the start is not a duration — it is how "the page
            // stated a start and no end" is stored, because a calendar event
            // must carry an end date (EKEvent has no "no end"). 48 of 134
            // events on 2026-08-02 were shaped this way, and rendering the
            // range gave "9PM-9PM". Compare INSTANTS, not the formatted
            // strings, so a genuine 24-hour event (same wall clock, next day)
            // still renders as a range.
            const endTime = formatTime(endDate);
            // All-day detection runs FIRST: a midnight-to-midnight event is
            // also start === end, and it must keep returning null (no time
            // shown) rather than rendering "12AM".
            if ((startTime === '12AM' && endTime === '12AM') || (startTime === '12AM' && endTime === '11:59PM')) {
                return null; // All day event, no time to display
            }
            if (endDate.getTime() === startDate.getTime()) {
                return startTime;
            }
            return `${startTime}-${endTime}`;
        }

        if (startDate._wasUTC === false && startTime === '12AM' && startDate.getHours() === 0 && startDate.getMinutes() === 0) {
            return null; // All day event, no time to display
        }
        
        return startTime;
    }

    getEventType(recurrence) {
        if (!recurrence) return 'routine';
        if (recurrence.includes('WEEKLY')) return 'weekly';
        if (recurrence.includes('MONTHLY')) return 'monthly';
        if (recurrence.includes('DAILY')) return 'daily';
        return 'recurring';
    }

    // Enhanced recurrence parsing for better display
    parseRecurrencePattern(recurrence) {
        if (!recurrence) return null;
        
        const rules = {};
        recurrence.split(';').forEach(rule => {
            const [key, value] = rule.split('=');
            rules[key] = value;
        });
        
        const pattern = {
            frequency: rules.FREQ || null,
            interval: parseInt(rules.INTERVAL) || 1,
            byDay: rules.BYDAY ? rules.BYDAY.split(',') : null,
            byMonthDay: rules.BYMONTHDAY ? rules.BYMONTHDAY.split(',').map(d => parseInt(d)) : null,
            bySetPos: rules.BYSETPOS ? rules.BYSETPOS.split(',').map(p => parseInt(p)) : null,
            until: rules.UNTIL || null,
            count: rules.COUNT ? parseInt(rules.COUNT) : null
        };
        
        return pattern;
    }

    // Get human-readable recurrence description
    getRecurrenceDescription(recurrence, eventDate) {
        if (!recurrence) return null;
        
        const pattern = this.parseRecurrencePattern(recurrence);
        if (!pattern) return null;
        
        // Handle weekly events.
        //
        // A weekly rule that names its day (FREQ=WEEKLY;BYDAY=SU) and one that
        // does not are the same night written two ways, so they get the same
        // words. This used to answer "Every Sun" for the first, which read as
        // a different cadence beside the plain "Weekly" on every other weekly
        // event — and the weekday is already in the row the badge sits next
        // to. The monthly branch below keeps its weekday, because there
        // ("1st Sat") the day is the information.
        if (pattern.frequency === 'WEEKLY') {
            return pattern.interval === 1 ? 'Weekly' : `Every ${pattern.interval} weeks`;
        }
        
        // Handle monthly events
        if (pattern.frequency === 'MONTHLY') {
            if (pattern.byDay && pattern.byDay.length === 1) {
                const dayCode = pattern.byDay[0];
                const dayIndex = this.getDayIndexFromCode(dayCode);
                if (dayIndex !== -1) {
                    const occurrence = this.getOccurrenceFromDayCode(dayCode);
                    if (occurrence > 0) {
                        const ordinal = this.getOrdinal(occurrence);
                        return `${ordinal} ${this.dayAbbrevs[dayIndex]}`;
                    } else if (occurrence < 0) {
                        return `Last ${this.dayAbbrevs[dayIndex]}`;
                    }
                }
            }
            if (pattern.byMonthDay && pattern.byMonthDay.length === 1) {
                const day = pattern.byMonthDay[0];
                const ordinal = this.getOrdinal(day);
                return `${ordinal} of month`;
            }
            return pattern.interval === 1 ? 'Monthly' : `Every ${pattern.interval} months`;
        }
        
        // Handle daily events
        if (pattern.frequency === 'DAILY') {
            return pattern.interval === 1 ? 'Daily' : `Every ${pattern.interval} days`;
        }
        
        return 'Recurring';
    }

    // Helper method to get day index from day code (e.g., "MO" -> 1, "-1SA" -> 6)
    getDayIndexFromCode(dayCode) {
        const dayMap = {
            'SU': 0, 'MO': 1, 'TU': 2, 'WE': 3, 'TH': 4, 'FR': 5, 'SA': 6
        };
        
        // Extract just the day part if the dayCode includes occurrence (e.g., "-1SA" -> "SA")
        const dayPart = dayCode.replace(/^-?\d+/, '');
        return dayMap[dayPart] !== undefined ? dayMap[dayPart] : -1;
    }

    // Helper method to get occurrence number from day code (e.g., "2TU" -> 2)
    getOccurrenceFromDayCode(dayCode) {
        const match = dayCode.match(/^(-?\d+)([A-Z]{2})$/);
        return match ? parseInt(match[1]) : 0;
    }

    // Helper method to get ordinal suffix (e.g., 1 -> "1st", 2 -> "2nd", 3 -> "3rd")
    getOrdinal(num) {
        const suffixes = ['th', 'st', 'nd', 'rd'];
        const v = num % 100;
        return num + (suffixes[(v - 20) % 10] || suffixes[v] || suffixes[0]);
    }

    // Get day difference between two dates (date-only, UTC-safe)
    getDayDifference(startDate, endDate) {
        const startUTC = Date.UTC(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
        const endUTC = Date.UTC(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
        return Math.floor((endUTC - startUTC) / 86400000);
    }

    // Returns true when `date` falls on the occurrence of a weekday described by `dayCode`
    // (e.g. "2TU" = 2nd Tuesday, "-1SA" = last Saturday, "MO" = any Monday).
    // Handles positive (1–5), zero (any), and negative (from end-of-month) occurrences.
    matchesMonthlyByDay(dayCode, date) {
        const dayIndex = this.getDayIndexFromCode(dayCode);
        if (dayIndex !== date.getDay()) return false;
        const occurrence = this.getOccurrenceFromDayCode(dayCode);
        if (!occurrence) return true; // no qualifier — any occurrence of this weekday matches
        const year = date.getFullYear();
        const month = date.getMonth();
        if (occurrence > 0) {
            const firstOfMonth = new Date(year, month, 1);
            const offset = (dayIndex - firstOfMonth.getDay() + 7) % 7;
            const targetDay = 1 + offset + (occurrence - 1) * 7;
            const lastDay = new Date(year, month + 1, 0).getDate();
            if (targetDay > lastDay) return false; // occurrence would spill into next month
            return date.getDate() === targetDay;
        }
        // Negative occurrence: -1 = last, -2 = second-to-last, etc.
        const lastOfMonth = new Date(year, month + 1, 0);
        const offset = (lastOfMonth.getDay() - dayIndex + 7) % 7;
        const lastOccurrence = lastOfMonth.getDate() - offset;
        const targetDay = lastOccurrence + (occurrence + 1) * 7;
        return date.getDate() === targetDay;
    }

    // Canonical recurring-event occurrence check.
    // Returns true when `event` (with a `recurrence` RRULE string and a `startDate`) recurs
    // on `targetDate`.  Handles DAILY, WEEKLY, MONTHLY (BYMONTHDAY / BYDAY), and YEARLY.
    doesRecurringEventOccurOnDate(event, targetDate) {
        if (!event || !event.recurrence || !event.startDate || !targetDate) return false;
        const pattern = this.parseRecurrencePattern(event.recurrence);
        if (!pattern || !pattern.frequency) return false;

        // Normalise both sides to local midnight so comparisons are day-only
        const eventStart = new Date(event.startDate);
        eventStart.setHours(0, 0, 0, 0);
        const checkDate = new Date(targetDate);
        checkDate.setHours(0, 0, 0, 0);

        if (checkDate < eventStart) return false;

        const interval = pattern.interval || 1;
        const daysSinceStart = this.getDayDifference(eventStart, checkDate);

        switch (pattern.frequency) {
            case 'DAILY':
                return daysSinceStart % interval === 0;

            case 'WEEKLY': {
                const dayCodes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
                const byDay = pattern.byDay && pattern.byDay.length
                    ? pattern.byDay
                    : [dayCodes[eventStart.getDay()]];
                if (!byDay.some(code => this.getDayIndexFromCode(code) === checkDate.getDay())) return false;
                return Math.floor(daysSinceStart / 7) % interval === 0;
            }

            case 'MONTHLY': {
                const monthDiff = (checkDate.getFullYear() - eventStart.getFullYear()) * 12
                    + (checkDate.getMonth() - eventStart.getMonth());
                if (monthDiff % interval !== 0) return false;
                if (pattern.byMonthDay && pattern.byMonthDay.length) {
                    return pattern.byMonthDay.includes(checkDate.getDate());
                }
                if (pattern.byDay && pattern.byDay.length) {
                    return pattern.byDay.some(code => this.matchesMonthlyByDay(code, checkDate));
                }
                return checkDate.getDate() === eventStart.getDate();
            }

            case 'YEARLY': {
                const yearDiff = checkDate.getFullYear() - eventStart.getFullYear();
                if (yearDiff < 0 || yearDiff % interval !== 0) return false;
                return eventStart.getMonth() === checkDate.getMonth()
                    && eventStart.getDate() === checkDate.getDate();
            }

            default:
                return false;
        }
    }


    // Enhanced day/time formatting with context - always uses pattern-first approach
    getEnhancedDayTimeDisplay(event, calendarView = 'week', calendarPeriod = null) {
        const { day, time } = event;
        
        // Convert full day names to abbreviations
        const dayAbbrevMap = {
            'Sunday': 'Sun',
            'Monday': 'Mon', 
            'Tuesday': 'Tue',
            'Wednesday': 'Wed',
            'Thursday': 'Thu',
            'Friday': 'Fri',
            'Saturday': 'Sat'
        };
        
        const abbreviatedDay = dayAbbrevMap[day] || day;
        const baseDisplay = time ? `${abbreviatedDay} ${time}` : abbreviatedDay;
        
        logger.debug('CALENDAR', 'Enhanced day/time display (simplified)', {
            eventName: event.name,
            day,
            abbreviatedDay,
            time,
            baseDisplay,
            calendarView
        });
        
        return baseDisplay;
    }

    /**
     * The zone an event's times are in, short enough to sit at the end of a
     * row: 'ET', 'CT', 'PT' for North America, 'GMT+2' where the generic name
     * is a whole phrase ("Netherlands Time"). Empty when the zone is unknown
     * or unusable — a wrong zone is worse than none.
     *
     * 'shortGeneric' is preferred over 'short' because it is DST-proof: a
     * share image outlives the clock change, and 'ET' stays true where 'EDT'
     * would not. Takes the event's own zone when it carries one, else the
     * city's (callers pass it in — CalendarCore has no city).
     */
    getTimeZoneLabel(event, fallbackZone = '') {
        const timeZone = (event && event.startTimezone) || fallbackZone;
        if (!timeZone) return '';
        let at = event && event.startDate ? new Date(event.startDate) : new Date();
        if (isNaN(at.getTime())) at = new Date();
        const read = (style) => {
            try {
                const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: style })
                    .formatToParts(at).find(p => p.type === 'timeZoneName');
                return part ? part.value : '';
            } catch (e) {
                return '';
            }
        };
        const generic = read('shortGeneric');
        if (generic && generic.length <= 5 && !/\s/.test(generic)) return generic;
        const short = read('short');
        return short && short.length <= 7 ? short : '';
    }

    // Get recurring badge content for the event badge system
    getRecurringBadgeContent(event) {
        const { recurring, eventType, recurrence, startDate } = event;
        
        if (!recurring || !recurrence) {
            // A saved single night carrying its cadence (notes `cadence:`)
            // reads like the series it belongs to — "Weekly", "Last Thu".
            const cadence = typeof event.cadence === 'string' ? event.cadence.trim() : '';
            return cadence ? this.getRecurrenceDescription(cadence, startDate) : null;
        }

        const recurrenceDesc = this.getRecurrenceDescription(recurrence, startDate);
        
        logger.debug('CALENDAR', 'Recurring badge content', {
            eventName: event.name,
            eventType,
            recurrenceDesc
        });
        
        return recurrenceDesc;
    }

    // Get date badge content for the event badge system
    getDateBadgeContent(event, calendarPeriod = null) {
        const { recurring, startDate } = event;
        
        // Timeline rail: each card IS one occurrence, so it wears its own
        // date — ABOVE the weekly suppression, because a weekly night's nine
        // near-identical timeline cards are otherwise distinguishable only
        // by position. This also makes the card's HTML independent of the
        // visible window: the period-derived badge below changes on every
        // window shift, and a changed card is a REBUILT card (sig mismatch),
        // which is what made favicons blink on arrival. Desktop
        // (railTimeline unset) keeps today's behaviour exactly.
        if (event.isExpanded && this.railTimeline) {
            const occDay = this.getBadgeDay(event);
            return occDay ? `${occDay.getMonth() + 1}/${occDay.getDate()}` : null;
        }

        // For weekly events, never show date badge (too many events to be useful)
        if (event.eventType === 'weekly') {
            return null;
        }
        
        if (!recurring) {
            // One-off event — show the date THE SAME WAY THE GRID PLACES IT
            // (see getBadgeDay: local parts of the LOGICAL start day).
            const day = this.getBadgeDay(event);
            return day ? `${day.getMonth() + 1}/${day.getDate()}` : null;
        }
        
        // Recurring event - show dates if we have calendar period context
        if (calendarPeriod && calendarPeriod.start && calendarPeriod.end) {
            const visibleDates = this.getVisibleEventDates(event, calendarPeriod.start, calendarPeriod.end);
            
            if (visibleDates.length === 0) {
                return null;
            }
            
            // For recurring events, show a cleaner format
            if (visibleDates.length === 1) {
                const d = visibleDates[0];
                return `${d.getMonth() + 1}/${d.getDate()}`;
            } else if (visibleDates.length <= 3) {
                // Show up to 3 dates cleanly
                const dateStrings = visibleDates.map(d => `${d.getMonth() + 1}/${d.getDate()}`);
                return dateStrings.join(', ');
            } else {
                // 4+ dates: show first date + count
                const first = visibleDates[0];
                const remaining = visibleDates.length - 1;
                return `${first.getMonth() + 1}/${first.getDate()} +${remaining} more`;
            }
        }
        
        // For monthly events without calendar context, show the seed day —
        // same logical-day rule as the grid (getBadgeDay).
        const seedDay = this.getBadgeDay(event);
        return seedDay ? `${seedDay.getMonth() + 1}/${seedDay.getDate()}` : null;
    }

    // The calendar day an event is BADGED and BUCKETED on, as a Date at local
    // midnight. One rule for every consumer: the grid places events by their
    // LOGICAL start (getLogicalStartDate rolls a pre-6AM start back to the
    // night it belongs to), and the day is read with LOCAL getters, never
    // toISOString() — the UTC date is already tomorrow for any evening event
    // west of UTC (review 2026-07-30), and the raw start is already the next
    // calendar day for a 1AM party (review 2026-08-22). startDate is always a
    // Date by the time events reach here (parseICalDate, the JSON reviver,
    // occurrence expansion, the festival merge); anything else yields null.
    getBadgeDay(event) {
        if (!event || !event.startDate) return null;
        const logical = typeof this.getLogicalStartDate === 'function'
            ? this.getLogicalStartDate(event)
            : null;
        const base = logical instanceof Date && !isNaN(logical.getTime())
            ? logical
            : (event.startDate instanceof Date ? event.startDate : new Date(event.startDate));
        if (!(base instanceof Date) || isNaN(base.getTime())) return null;
        return new Date(base.getFullYear(), base.getMonth(), base.getDate());
    }

    // Get all dates when an event occurs within a given period
    getVisibleEventDates(event, periodStart, periodEnd) {
        const dates = [];
        
        if (!event.recurring || !event.recurrence) {
            // One-off event - check if it falls within the period (logical
            // day, local parts — getBadgeDay).
            const eventDate = this.getBadgeDay(event);
            if (!eventDate) return dates;
            if (eventDate >= periodStart && eventDate <= periodEnd) {
                dates.push(eventDate);
            }
            return dates;
        }
        
        // Recurring event - generate all occurrences within the period
        const pattern = this.parseRecurrencePattern(event.recurrence);
        if (!pattern) return dates;
        
        logger.debug('CALENDAR', 'Generating visible event dates for recurring event', {
            eventName: event.name,
            recurrence: event.recurrence,
            pattern: pattern,
            periodStart: periodStart.toISOString().split('T')[0],
            periodEnd: periodEnd.toISOString().split('T')[0]
        });
        
        // Seed day: the loader's expanded occurrences carry local evening
        // times, and the badge must name the day the grid buckets (getBadgeDay).
        const eventStartDate = this.getBadgeDay(event);
        if (!eventStartDate) return dates;
        if (eventStartDate > periodEnd) return dates;
        
        // For weekly events, check each day in the period with interval handling
        if (pattern.frequency === 'WEEKLY') {
            const interval = pattern.interval || 1;
            const targetDays = pattern.byDay && pattern.byDay.length > 0
                ? pattern.byDay
                    .map(dayCode => this.getDayIndexFromCode(dayCode))
                    .filter(dayIndex => dayIndex !== -1)
                : [eventStartDate.getDay()];
            
            if (targetDays.length === 0) {
                logger.warn('CALENDAR', 'Invalid BYDAY values in weekly recurrence', {
                    eventName: event.name,
                    byDay: pattern.byDay
                });
                return dates;
            }
            
            // Check each day in the period to see if it matches the target days and interval
            const current = new Date(periodStart);
            while (current <= periodEnd) {
                if (current >= eventStartDate && targetDays.includes(current.getDay())) {
                    const daysSinceStart = this.getDayDifference(eventStartDate, current);
                    const weeksSinceStart = Math.floor(daysSinceStart / 7);
                    if (weeksSinceStart % interval === 0) {
                        dates.push(new Date(current));
                    }
                }
                current.setDate(current.getDate() + 1);
            }
            
            logger.debug('CALENDAR', 'Weekly event dates found', {
                eventName: event.name,
                targetDays: targetDays.map(dayIndex => this.dayNames[dayIndex]),
                interval,
                datesFound: dates.map(d => d.toISOString().split('T')[0])
            });
            
            return dates;
        }
        
        // For other frequencies, use the original iterative approach
        let current = new Date(eventStartDate);
        const maxIterations = 100; // Safety limit
        let iterations = 0;
        
        while (current <= periodEnd && iterations < maxIterations) {
            if (current >= periodStart) {
                dates.push(new Date(current));
            }
            
            // Advance to next occurrence
            switch (pattern.frequency) {
                case 'DAILY':
                    current.setDate(current.getDate() + pattern.interval);
                    break;
                case 'MONTHLY':
                    current.setMonth(current.getMonth() + pattern.interval);
                    break;
                default:
                    throw new Error(`Unsupported recurrence frequency: ${pattern.frequency}`);
            }
            
            iterations++;
        }
        
        return dates;
    }

    parseICalDate(icalDate) {
        if (!icalDate) return new Date();
        
        // Check if the date has timezone information
        let timezone = null;
        let dateStr = icalDate;
        let wasUTC = false; // Track if the original date was in UTC format
        
        // Check for TZID parameter (e.g., TZID=America/New_York:20240315T190000)
        if (icalDate.includes('TZID=')) {
            const tzMatch = icalDate.match(/TZID=([^:]+):(.+)/);
            if (tzMatch) {
                timezone = tzMatch[1];
                dateStr = tzMatch[2];
            }
        }
        
        if (dateStr.includes('T')) {
            // DateTime format: YYYYMMDDTHHMMSS[Z]
            const isUTC = dateStr.endsWith('Z');
            wasUTC = isUTC; // Store for debugging
            const cleanDate = dateStr.replace(/[TZ]/g, '');
            
            if (cleanDate.length >= 8) {
                const year = parseInt(cleanDate.substring(0, 4));
                const month = parseInt(cleanDate.substring(4, 6));
                const day = parseInt(cleanDate.substring(6, 8));
                const hour = parseInt(cleanDate.substring(8, 10) || '00');
                const minute = parseInt(cleanDate.substring(10, 12) || '00');
                const second = parseInt(cleanDate.substring(12, 14) || '00');
                
                let date;
                
                if (!isUTC && !timezone) {
                    // Floating time (no Z suffix, no TZID) - no timezone context, treat as local date
                    date = new Date(year, month - 1, day, hour, minute, second);
                    
                    logger.debug('CALENDAR', 'Floating time (no TZID), created as local date object', {
                        calendarTime: `${year}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')} ${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`,
                        localDisplay: date.toLocaleString(),
                        resultDate: date.toString(),
                        note: 'Floating time (no TZID specified), created as local date'
                    });
                } else {
                    // Step 1: Get a proper UTC timestamp regardless of source timezone.
                    // For Z (UTC): time components are already UTC.
                    // For TZID: convert from the named timezone to UTC.
                    if (isUTC) {
                        date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
                    } else {
                        // TZID: convert from the named timezone to UTC using the Intl offset trick
                        try {
                            const provisionalUTC = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
                            const tzFormatter = new Intl.DateTimeFormat('en-CA', {
                                timeZone: timezone,
                                year: 'numeric',
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                                hourCycle: 'h23'
                            });
                            const tzParts = tzFormatter.formatToParts(provisionalUTC);
                            const tzY = parseInt(tzParts.find(p => p.type === 'year')?.value);
                            const tzMo = parseInt(tzParts.find(p => p.type === 'month')?.value) - 1;
                            const tzD = parseInt(tzParts.find(p => p.type === 'day')?.value);
                            const tzH = parseInt(tzParts.find(p => p.type === 'hour')?.value);
                            const tzMi = parseInt(tzParts.find(p => p.type === 'minute')?.value);
                            const tzS = parseInt(tzParts.find(p => p.type === 'second')?.value);
                            if ([tzY, tzMo, tzD, tzH, tzMi, tzS].some(isNaN)) {
                                throw new Error(`Incomplete format parts for timezone: ${timezone}`);
                            }
                            const tzProvisionDate = new Date(Date.UTC(tzY, tzMo, tzD, tzH, tzMi, tzS));
                            date = new Date(provisionalUTC.getTime() + (provisionalUTC.getTime() - tzProvisionDate.getTime()));
                        } catch (error) {
                            logger.warn('CALENDAR', 'Failed to convert TZID to UTC using Intl API, using floating time', {
                                error: error.message,
                                timezone: timezone
                            });
                            date = new Date(year, month - 1, day, hour, minute, second);
                            date._wasUTC = wasUTC;
                            return date;
                        }
                    }
                    
                    // Step 2: Convert UTC date to the calendar's city timezone as a local Date object.
                    // This ensures events display in the city's time regardless of where the user is.
                    if (this.timezoneData && this.calendarTimezone === this.timezoneData.tzid) {
                        // VTIMEZONE data available - use pre-parsed offset
                        const offset = this.getTimezoneOffsetForDate(date);
                        if (offset !== null) {
                            const calendarOffset = this.parseOffsetString(offset);
                            const tempDate = new Date(date.getTime() + (calendarOffset * 60 * 1000));
                            const localYear = tempDate.getUTCFullYear();
                            const localMonth = tempDate.getUTCMonth();
                            const localDay = tempDate.getUTCDate();
                            const localHour = tempDate.getUTCHours();
                            const localMinute = tempDate.getUTCMinutes();
                            const localSecond = tempDate.getUTCSeconds();
                            date = new Date(localYear, localMonth, localDay, localHour, localMinute, localSecond);
                            logger.debug('CALENDAR', 'Converted to calendar timezone using VTIMEZONE data', {
                                inputTimezone: isUTC ? 'UTC' : timezone,
                                calendarTimezone: this.calendarTimezone,
                                calendarOffset: offset,
                                convertedLocal: `${localYear}-${(localMonth + 1).toString().padStart(2, '0')}-${localDay.toString().padStart(2, '0')} ${localHour.toString().padStart(2, '0')}:${localMinute.toString().padStart(2, '0')}`,
                                resultDate: date.toString(),
                                note: 'Created local Date object in calendar city timezone'
                            });
                        }
                    } else if (this.calendarTimezone) {
                        // No VTIMEZONE data - use Intl API to convert UTC to calendar timezone
                        try {
                            const cityFormatter = new Intl.DateTimeFormat('en-CA', {
                                timeZone: this.calendarTimezone,
                                year: 'numeric',
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                                hourCycle: 'h23'
                            });
                            const cityParts = cityFormatter.formatToParts(date);
                            const localYear = parseInt(cityParts.find(p => p.type === 'year')?.value);
                            const localMonth = parseInt(cityParts.find(p => p.type === 'month')?.value) - 1;
                            const localDay = parseInt(cityParts.find(p => p.type === 'day')?.value);
                            const localHour = parseInt(cityParts.find(p => p.type === 'hour')?.value);
                            const localMinute = parseInt(cityParts.find(p => p.type === 'minute')?.value);
                            const localSecond = parseInt(cityParts.find(p => p.type === 'second')?.value);
                            if ([localYear, localMonth, localDay, localHour, localMinute, localSecond].some(isNaN)) {
                                throw new Error(`Incomplete format parts for calendar timezone: ${this.calendarTimezone}`);
                            }
                            date = new Date(localYear, localMonth, localDay, localHour, localMinute, localSecond);
                            logger.debug('CALENDAR', 'Converted to calendar timezone using Intl API', {
                                inputTimezone: isUTC ? 'UTC' : timezone,
                                calendarTimezone: this.calendarTimezone,
                                convertedLocal: `${localYear}-${(localMonth + 1).toString().padStart(2, '0')}-${localDay.toString().padStart(2, '0')} ${localHour.toString().padStart(2, '0')}:${localMinute.toString().padStart(2, '0')}`,
                                resultDate: date.toString(),
                                note: 'Created local Date object in calendar city timezone using Intl API'
                            });
                        } catch (error) {
                            logger.warn('CALENDAR', 'Failed to convert to calendar timezone using Intl API', {
                                error: error.message,
                                calendarTimezone: this.calendarTimezone
                            });
                        }
                    } else {
                        // No calendar timezone data - keep the UTC Date as-is
                        logger.debug('CALENDAR', 'No calendar timezone data, keeping UTC date', {
                            inputTimezone: isUTC ? 'UTC' : timezone,
                            resultDate: date.toString(),
                            resultISO: date.toISOString(),
                            note: 'No calendar timezone data available for city conversion'
                        });
                    }
                }
                
                // Store wasUTC flag on the date object for debugging
                date._wasUTC = wasUTC;
                
                return date;
            }
        } else if (dateStr.length === 8) {
            // Date only format: YYYYMMDD (all-day event)
            const year = dateStr.substring(0, 4);
            const month = dateStr.substring(4, 6);
            const day = dateStr.substring(6, 8);
            
            const date = new Date(`${year}-${month}-${day}T00:00:00`);
            date._wasUTC = false; // All-day events are not UTC
            
            return date;
        }
        
        const fallbackDate = new Date();
        fallbackDate._wasUTC = false;
        return fallbackDate;
    }
    
    // Get the timezone offset for a specific date (returns the offset string like "-0700" or "-0800")
    getTimezoneOffsetForDate(date) {
        if (!this.timezoneData) return null;
        
        // Determine if we're in daylight or standard time
        const isDaylight = this.isInDaylightTime(date);
        const timezoneSection = isDaylight ? this.timezoneData.daylight : this.timezoneData.standard;
        
        return timezoneSection ? timezoneSection.offsetTo : null;
    }
    
    // Parse offset string (e.g., "-0700") to minutes
    parseOffsetString(offsetStr) {
        if (!offsetStr) return 0;
        
        const match = offsetStr.match(/^([+-])(\d{2})(\d{2})$/);
        if (!match) return 0;
        
        const sign = match[1] === '+' ? 1 : -1;
        const hours = parseInt(match[2]);
        const minutes = parseInt(match[3]);
        
        // Return offset in minutes
        // For -0700: returns -420 (7 hours behind UTC)
        // For +0530: returns +330 (5.5 hours ahead of UTC)
        return sign * (hours * 60 + minutes);
    }

    // Check if a date is in daylight saving time based on VTIMEZONE data
    isInDaylightTime(date) {
        if (!this.timezoneData || !this.timezoneData.daylight) return false;
        
        const daylight = this.timezoneData.daylight;
        if (!daylight.rrule) return false;
        
        // Parse the RRULE to determine daylight saving rules
        // Example: FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
        const rules = {};
        daylight.rrule.split(';').forEach(rule => {
            const [key, value] = rule.split('=');
            rules[key] = value;
        });
        
        if (rules.FREQ !== 'YEARLY') return false;
        
        const year = date.getFullYear();
        const month = date.getMonth() + 1; // JavaScript months are 0-based
        
        // Check if we have the necessary rules
        if (!rules.BYMONTH || !rules.BYDAY) return false;
        
        // Calculate daylight start date
        const daylightStartMonth = parseInt(rules.BYMONTH);
        const daylightStartDate = this.calculateByDayDate(year, daylightStartMonth, rules.BYDAY);
        
        // Calculate standard start date (from standard section)
        if (!this.timezoneData.standard || !this.timezoneData.standard.rrule) return false;
        
        const standardRules = {};
        this.timezoneData.standard.rrule.split(';').forEach(rule => {
            const [key, value] = rule.split('=');
            standardRules[key] = value;
        });
        
        const standardStartMonth = parseInt(standardRules.BYMONTH);
        const standardStartDate = this.calculateByDayDate(year, standardStartMonth, standardRules.BYDAY);
        
        // Check if date falls within daylight saving time
        if (daylightStartDate && standardStartDate) {
            if (daylightStartMonth < standardStartMonth) {
                // Northern hemisphere (daylight in middle of year)
                return date >= daylightStartDate && date < standardStartDate;
            } else {
                // Southern hemisphere (daylight at start/end of year)
                return date >= daylightStartDate || date < standardStartDate;
            }
        }
        
        return false;
    }
    
    // Calculate the specific date for a BYDAY rule (e.g., 2SU = second Sunday)
    calculateByDayDate(year, month, bydayRule) {
        // Parse BYDAY rule (e.g., "2SU" = second Sunday, "-1SU" = last Sunday)
        const match = bydayRule.match(/^(-?\d+)([A-Z]{2})$/);
        if (!match) return null;
        
        const occurrence = parseInt(match[1]);
        const dayCode = match[2];
        
        // Convert day code to day number
        const dayCodeToDayNumber = {
            'SU': 0, 'MO': 1, 'TU': 2, 'WE': 3, 'TH': 4, 'FR': 5, 'SA': 6
        };
        
        const targetDayOfWeek = dayCodeToDayNumber[dayCode];
        if (targetDayOfWeek === undefined) return null;
        
        // Calculate the date
        const firstDay = new Date(year, month - 1, 1);
        const firstDayOfWeek = firstDay.getDay();
        
        let targetDate;
        if (occurrence > 0) {
            // Positive occurrence (1st, 2nd, 3rd, etc.)
            let daysUntilTarget = (targetDayOfWeek - firstDayOfWeek + 7) % 7;
            if (daysUntilTarget === 0 && occurrence > 1) daysUntilTarget = 7;
            
            targetDate = new Date(year, month - 1, 1 + daysUntilTarget + (occurrence - 1) * 7);
        } else {
            // Negative occurrence (last, second-to-last, etc.)
            const lastDay = new Date(year, month, 0);
            const lastDayOfWeek = lastDay.getDay();
            
            let daysFromEnd = (lastDayOfWeek - targetDayOfWeek + 7) % 7;
            if (daysFromEnd === 0 && occurrence < -1) daysFromEnd = 7;
            
            targetDate = new Date(year, month - 1, lastDay.getDate() - daysFromEnd + (occurrence + 1) * 7);
        }
        
        // Add time component from DTSTART if available
        if (this.timezoneData.daylight && this.timezoneData.daylight.dtstart) {
            const timeMatch = this.timezoneData.daylight.dtstart.match(/T(\d{2})(\d{2})(\d{2})/);
            if (timeMatch) {
                targetDate.setHours(parseInt(timeMatch[1]), parseInt(timeMatch[2]), parseInt(timeMatch[3]));
            }
        }
        
        return targetDate;
    }

    // Date range utility methods
    getWeekBounds(date) {
        const start = new Date(date);
        const day = start.getDay();
        start.setDate(start.getDate() - day);
        start.setHours(0, 0, 0, 0);
        
        const end = new Date(start);
        end.setDate(start.getDate() + 6);
        end.setHours(23, 59, 59, 999);
        
        return { start, end };
    }

    getMonthBounds(date) {
        const start = new Date(date.getFullYear(), date.getMonth(), 1);
        start.setHours(0, 0, 0, 0);
        
        const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
        end.setHours(23, 59, 59, 999);
        
        return { start, end };
    }

    getLocalHour(dateObj, timezone) {
        if (!dateObj || Number.isNaN(dateObj.getTime())) return null;
        // Event dates are stored as local Date objects representing their calendar's local time,
        // so getHours() directly gives the correct local hour without secondary timezone conversion.
        return dateObj.getHours();
    }

    // Get logical start date for event (shifts late-night events < 6am to previous day)
    getLogicalStartDate(event) {
        if (!event.startDate) return null;
        const logicalDate = new Date(event.startDate);
        const isAllDay = event.time === null;
        const localHour = this.getLocalHour(logicalDate, this.calendarTimezone);
        if (!isAllDay && localHour !== null && localHour < 6) {
            logicalDate.setDate(logicalDate.getDate() - 1);
        }
        return logicalDate;
    }

    // Get logical end date for event
    getLogicalEndDate(event) {
        if (!event.endDate) return null;
        const logicalDate = new Date(event.endDate);
        const isAllDay = event.time === null;

        let localHour = this.getLocalHour(logicalDate, this.calendarTimezone);

        if (localHour !== null && localHour === 0 && logicalDate.getMinutes() === 0 && logicalDate.getSeconds() === 0) {
            logicalDate.setTime(logicalDate.getTime() - 1);
            // Recalculate localHour after the 1-second adjustment
            localHour = this.getLocalHour(logicalDate, this.calendarTimezone);
        }

        // A party that runs until 6-something AM is still the same night.
        // The start-side cutoff shifts a 1AM start back a day; ending the
        // shift at 05:59 made a 1AM-6AM event span two logical days and
        // render as a multi-day bar (owner report, 2026-08: BEEFMINCE
        // Sitges, GOLDILOXX NYC). End times through 06:59 now shift too.
        if (!isAllDay && localHour !== null && localHour < 7) {
            logicalDate.setDate(logicalDate.getDate() - 1);
        }
        return logicalDate;
    }

    // Check if event is a multi-day event
    isMultiDay(event) {
        if (!event.startDate || !event.endDate) return false;

        const logicalStart = this.getLogicalStartDate(event);
        const logicalEnd = this.getLogicalEndDate(event);

        const startKey = `${logicalStart.getFullYear()}-${logicalStart.getMonth()}-${logicalStart.getDate()}`;
        const endKey = `${logicalEnd.getFullYear()}-${logicalEnd.getMonth()}-${logicalEnd.getDate()}`;

        return startKey !== endKey;
    }

    // Check if event falls within a date range
    isEventInPeriod(eventDate, start, end, eventEndDate = null) {
        // If it's a multi-day event and we have an end date, check if any part of the event overlaps with the period
        if (eventEndDate) {
            // Adjust end date if it's exactly midnight, so it doesn't spill over to the next day
            const adjustedEnd = new Date(eventEndDate);
            if (adjustedEnd.getHours() === 0 && adjustedEnd.getMinutes() === 0) {
                 adjustedEnd.setTime(adjustedEnd.getTime() - 1);
            }
            return (eventDate <= end && adjustedEnd >= start);
        }

        // Single day event
        return eventDate >= start && eventDate <= end;
    }

    // Handle recurring events
    isRecurringEventInPeriod(event, start, end) {
        if (!event.recurring || !event.recurrence) return false;
        
        const eventStartDate = new Date(event.startDate);
        if (eventStartDate > end) return false;
        
        // Check if the recurrence pattern matches the period
        const rules = event.recurrence.split(';');
        let freq = null;
        let interval = 1;
        
        for (const rule of rules) {
            const [key, value] = rule.split('=');
            if (key === 'FREQ') freq = value;
            if (key === 'INTERVAL') interval = parseInt(value);
        }
        
        if (!freq) return false;
        
        // Simple recurring event check
        let current = new Date(eventStartDate);
        while (current <= end) {
            if (current >= start && current <= end) {
                return true;
            }
            
            switch (freq) {
                case 'DAILY':
                    current.setDate(current.getDate() + interval);
                    break;
                case 'WEEKLY':
                    current.setDate(current.getDate() + (7 * interval));
                    break;
                case 'MONTHLY':
                    current.setMonth(current.getMonth() + interval);
                    break;
                default:
                    return false;
            }
        }
        
        return false;
    }

    // Filter events by date range
    filterEventsByDateRange(events, startDate, endDate) {
        return events.filter(event => {
            const eventDate = new Date(event.startDate);
            const eventEndDate = event.endDate ? new Date(event.endDate) : null;
            return this.isEventInPeriod(eventDate, startDate, endDate, eventEndDate) ||
                   this.isRecurringEventInPeriod(event, startDate, endDate);
        });
    }

    // Load calendar data from iCal URL
    async loadCalendarData(calendarId) {
        try {
            logger.time('CALENDAR', 'Calendar data loading');
            logger.apiCall('CALENDAR', `Loading calendar data for ID: ${calendarId}`);
            
            const icalUrl = `https://calendar.google.com/calendar/ical/${calendarId}/public/basic.ics`;
            const response = await fetch(icalUrl);
            
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            
            const icalData = await response.text();
            const events = this.parseICalData(icalData);
            
            this.eventsData = events;
            this.allEvents = events;
            
            logger.timeEnd('CALENDAR', 'Calendar data loading');
            logger.componentLoad('CALENDAR', 'Calendar data loaded successfully', {
                eventCount: events.length,
                calendarId: calendarId
            });
            
            return events;
        } catch (error) {
            logger.componentError('CALENDAR', 'Failed to load calendar data', error);
            throw error;
        }
    }

    // Fetch a Google Calendar ICS via CORS proxy with cache-busting.
    // calendarId: Google Calendar ID string
    // options.timeoutMs: per-proxy timeout in ms (default 12000)
    // Returns the raw ICS text on success, throws if all proxies fail.
    async fetchICalViaProxy(calendarId, options = {}) {
        const timeoutMs = options.timeoutMs || 12000;
        // Append a cache-busting nonce so proxies always fetch fresh data.
        const icalUrl = `https://calendar.google.com/calendar/ical/${calendarId}/public/basic.ics?_nc=${Date.now()}`;
        const proxyBuilders = [
            (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
            (url) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
            (url) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
            (url) => `https://corsproxy.io/?${encodeURIComponent(url)}`
        ];
        for (let i = 0; i < proxyBuilders.length; i++) {
            const proxyUrl = proxyBuilders[i](icalUrl);
            try {
                logger.info('CALENDAR', 'Attempting to fetch iCal via CORS proxy', {
                    calendarId,
                    proxyIndex: i,
                    proxyUrlPreview: proxyUrl.split('?')[0]
                });
                const fetchPromise = fetch(proxyUrl, {
                    method: 'GET',
                    headers: { 'Accept': 'text/calendar,text/plain,*/*' },
                    cache: 'no-cache'
                });
                const timeoutPromise = new Promise((_, reject) => {
                    setTimeout(() => reject(new Error(`Proxy request timed out after ${timeoutMs / 1000} seconds`)), timeoutMs);
                });
                const response = await Promise.race([fetchPromise, timeoutPromise]);
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
                }
                const text = await response.text();
                if (!text || !text.includes('BEGIN:VCALENDAR')) {
                    throw new Error('Invalid iCal data received via proxy');
                }
                logger.apiCall('CALENDAR', 'Successfully fetched iCal via CORS proxy', {
                    calendarId,
                    proxyIndex: i,
                    dataLength: text.length
                });
                return text;
            } catch (error) {
                logger.warn('CALENDAR', 'CORS proxy attempt failed', {
                    calendarId,
                    proxyIndex: i,
                    error: error.message
                });
            }
        }
        throw new Error('All CORS proxy attempts failed');
    }

    // Get the effective timezone for an event
    getEventTimezone(event) {
        // Priority order:
        // 1. Event-specific timezone (from DTSTART;TZID=...)
        // 2. Calendar default timezone (from X-WR-TIMEZONE)
        // 3. System default (browser timezone)
        
        if (event.startTimezone) {
            return {
                tzid: event.startTimezone,
                source: 'event',
                data: this.timezoneData && this.timezoneData.tzid === event.startTimezone ? this.timezoneData : null
            };
        }
        
        if (event.calendarTimezone || this.calendarTimezone) {
            const timezone = event.calendarTimezone || this.calendarTimezone;
            return {
                tzid: timezone,
                source: 'calendar',
                data: this.timezoneData && this.timezoneData.tzid === timezone ? this.timezoneData : null
            };
        }
        
        // Fallback to browser timezone
        return {
            tzid: Intl.DateTimeFormat().resolvedOptions().timeZone,
            source: 'system',
            data: null
        };
    }
    
    // Get timezone offset for a specific date
    getTimezoneOffset(date, timezoneInfo) {
        if (!timezoneInfo || !timezoneInfo.data) {
            // Use standard JavaScript timezone handling
            return date.getTimezoneOffset();
        }
        
        const tzData = timezoneInfo.data;
        const isDaylight = this.isInDaylightTime(date);
        const section = isDaylight ? tzData.daylight : tzData.standard;
        
        if (!section || !section.offsetTo) {
            return date.getTimezoneOffset();
        }
        
        // Parse offset string (e.g., "-0500" or "-0400")
        const offsetMatch = section.offsetTo.match(/^([+-])(\d{2})(\d{2})$/);
        if (!offsetMatch) {
            return date.getTimezoneOffset();
        }
        
        const sign = offsetMatch[1] === '+' ? 1 : -1;
        const hours = parseInt(offsetMatch[2]);
        const minutes = parseInt(offsetMatch[3]);
        
        // Return offset in minutes (negative for timezones ahead of UTC)
        return -(sign * (hours * 60 + minutes));
    }

    // ========== VENUES: WHAT A VENUE VALUE NAMES ==========
    //
    // A calendar event's venue slot (`bar`) is a spelling. Three questions are
    // asked of it wherever the site labels or groups by venue (the cards, the
    // pill tooltips, the map pins' icons, the share previews), and they are
    // answered here once:
    //
    //   1. Is it one of the city's CURATED bars (data/bars/<city>.json)? Then
    //      the curated name is shown, whatever the event spells: "Rockbar" and
    //      "Rockbar NYC", "Nowhere" and "Nowhere Bar" are one venue.
    //   2. Is it a NOTE rather than a place? The owner writes "Check instagram
    //      for this week's location." for a roaming night. No pin, not a
    //      curated bar and shaped like a sentence = a note: shown as words,
    //      never as a place name, a map link or an "at <venue>".
    //   3. Otherwise it is a place, shown as written.
    //
    // The name rungs MIRROR the scraper's SharedCore.resolveCuratedBarOfName /
    // areBarValuesOneBar / cityBareBarNameKey / bareBarNameKey in
    // scripts/shared-core.js (the scraper keeps a saved spelling when two
    // names are one curated bar, so the page is where they become one label).
    // Keep the two in step; the page never loads scraper code.

    // A name as lowercase words: accents folded, apostrophes and full stops
    // closed up ("Ty's" → tys, "L.A." → la), everything else a word break.
    venueNameWords(name) {
        return String(name === null || name === undefined ? '' : name)
            .normalize('NFD').replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .replace(/['’.]/g, '')
            .split(/[^a-z0-9]+/)
            .filter(Boolean);
    }

    // Whole-name key: case, punctuation and a leading "the" set aside.
    venueNameKey(name) {
        return String(name || '')
            .toLowerCase()
            .replace(/^\s*the\s+/, '')
            .replace(/[^a-z0-9]/g, '');
    }

    // The words a city config calls its own city (key, name, patterns,
    // aliases), each as a word list, longest first.
    cityOwnNameWordLists(cityKey, cityConfig) {
        const key = String(cityKey || '').trim().toLowerCase();
        if (!key) return [];
        const config = cityConfig && typeof cityConfig === 'object' ? cityConfig : {};
        const names = [key, config.name]
            .concat(Array.isArray(config.patterns) ? config.patterns : [])
            .concat(Array.isArray(config.aliases) ? config.aliases : []);
        const lists = [];
        const seen = new Set();
        names.forEach(name => {
            const words = this.venueNameWords(name);
            if (words.length === 0 || seen.has(words.join(' '))) return;
            seen.add(words.join(' '));
            lists.push(words);
        });
        lists.sort((a, b) => b.length - a.length);
        return lists;
    }

    // A venue name with the leading "the" and the city's own names removed,
    // as one key ("The Eagle" and "Eagle NYC" are both "eagle" in nyc). ''
    // when the city has no names or nothing is left.
    cityBareVenueNameKey(name, cityNameWordLists) {
        if (!Array.isArray(cityNameWordLists) || cityNameWordLists.length === 0) return '';
        let words = this.venueNameWords(name);
        if (words[0] === 'the') words = words.slice(1);
        const kept = [];
        for (let index = 0; index < words.length;) {
            const cityName = cityNameWordLists.find(list => list.every((word, offset) => words[index + offset] === word));
            if (cityName) { index += cityName.length; continue; }
            kept.push(words[index]);
            index += 1;
        }
        return kept.join('');
    }

    // The same key with one venue word dropped ("Nowhere Bar" → nowhere,
    // "Bar Diamant Rouge" → diamantrouge), never below five characters.
    venueBareNameKey(name, normalizedKey = null) {
        let key = normalizedKey !== null ? normalizedKey : this.venueNameKey(name);
        if (/^\s*(?:the\s+)?bar\s+\S/i.test(String(name || '')) && key.startsWith('bar') && key.length - 3 >= 5) key = key.slice(3);
        const stripped = key.replace(/(bar|pub|club|lounge|tavern|saloon|nightclub)$/, '');
        return stripped.length >= 5 ? stripped : key;
    }

    // The curated bar of the city a venue value answers to, or null: the whole
    // name, then the name with the city's own names set aside, then that key
    // with one venue word dropped. Past the whole-name rung exactly ONE
    // curated bar must answer, so two bars are never folded together.
    resolveCuratedBar(value, cityBars, cityKey, cityConfig) {
        const text = typeof value === 'string' ? value.trim() : '';
        if (!text || !Array.isArray(cityBars) || cityBars.length === 0) return null;
        const named = cityBars.filter(bar => bar && typeof bar.name === 'string' && bar.name.trim());
        const whole = this.venueNameKey(text);
        if (!whole) return null;
        const exact = named.find(bar => this.venueNameKey(bar.name) === whole);
        if (exact) return exact;
        const cityNames = this.cityOwnNameWordLists(cityKey, cityConfig);
        const onlyAnswer = keyOf => {
            const key = keyOf(text);
            if (!key) return null;
            const answers = named.filter(bar => keyOf(bar.name) === key);
            return answers.length === 1 ? answers[0] : null;
        };
        if (cityNames.length > 0) {
            const bare = this.cityBareVenueNameKey(text, cityNames);
            if (bare) {
                const answers = named.filter(bar => this.cityBareVenueNameKey(bar.name, cityNames) === bare);
                // Two curated bars sharing the bare name: the value names
                // neither (the scraper's rule), and the last rung is not tried.
                if (answers.length === 1) return answers[0];
                if (answers.length > 1) return null;
            }
        }
        return onlyAnswer(name => this.venueBareNameKey(name, this.cityBareVenueNameKey(name, cityNames) || this.venueNameKey(name)));
    }

    // Does the text read as a sentence rather than a name? Shape only, no
    // word list: at least four words, and either it ends like a sentence (a
    // full stop, ! or ? after a lowercase word of three letters or more, so
    // "Bar Inc." and "5th St." stay names) or most of its words are written
    // in lowercase (names are capitalised; "location announced the day
    // before" is not). Scripts without letter case never read as sentences.
    isSentenceShapedVenue(value) {
        const text = String(value === null || value === undefined ? '' : value).trim();
        if (!text) return false;
        const words = text.split(/\s+/).filter(word => /\p{L}/u.test(word));
        if (words.length < 4) return false;
        const startsLower = word => {
            const first = (word.match(/\p{L}/u) || [''])[0];
            return first !== '' && first === first.toLowerCase() && first !== first.toUpperCase();
        };
        const last = words[words.length - 1];
        const lastLetters = last.replace(/[^\p{L}]/gu, '');
        if (/[.!?]["'’”)]*$/.test(text) && lastLetters.length >= 3 && lastLetters === lastLetters.toLowerCase() && startsLower(last)) return true;
        const lower = words.filter(startsLower).length;
        return lower / words.length >= 0.6;
    }

    hasVenueCoordinates(event) {
        const lat = Number(event && event.coordinates && event.coordinates.lat);
        const lng = Number(event && event.coordinates && event.coordinates.lng);
        return Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0;
    }

    // What the venue slot of one event is, for display:
    //   kind 'bar'   — a curated bar of the city; label is the CURATED name
    //   kind 'note'  — words, not a place (see above); label is the words
    //   kind 'place' — a place as written ('Location' when only a pin exists)
    //   kind 'none'  — nothing to show
    // `key` is what to group by: one curated bar is one key however spelled.
    describeVenue(event, cityBars, cityKey, cityConfig) {
        const raw = event && typeof event.bar === 'string' ? event.bar.trim() : '';
        const hasCoordinates = this.hasVenueCoordinates(event);
        const bar = raw ? this.resolveCuratedBar(raw, cityBars, cityKey, cityConfig) : null;
        if (bar) return { kind: 'bar', label: bar.name.trim(), raw, bar, hasCoordinates, key: `bar:${this.venueNameKey(bar.name)}` };
        if (raw && !hasCoordinates && this.isSentenceShapedVenue(raw)) {
            return { kind: 'note', label: raw, raw, bar: null, hasCoordinates, key: '' };
        }
        if (raw) return { kind: 'place', label: raw, raw, bar: null, hasCoordinates, key: `name:${this.venueNameKey(raw)}` };
        if (hasCoordinates) return { kind: 'place', label: 'Location', raw, bar: null, hasCoordinates, key: '' };
        return { kind: 'none', label: '', raw, bar: null, hasCoordinates, key: '' };
    }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
    module.exports = CalendarCore;
} else {
    window.CalendarCore = CalendarCore;
}
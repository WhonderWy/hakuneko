import DownloadJob from './DownloadJob.mjs';

const statusDefinitions = {
    queued: 'queued', // chapter/manga that is queued for download to the users device
};

// Default suspended connectors (keyed by connector ID) that are seeded when the suspended
// connectors storage is created for the first time (one-time migration).
const suspendedConnectorsSeed = {
    yanmaga: { manual: true } // Yanmaga is broken and shall not be used for batch downloads
};

export default class DownloadManager extends EventTarget {

    constructor() {
        super();
        this.queue = [];
        // keeps track of the last failed download per (connector, series, chapter) key
        // -> used to prevent retrying failed chapter downloads within the cooldown window
        this.failedDownloads = {};
        // keeps track of suspended connectors (suspended manually or by failing for a long time)
        // -> used to skip suspended connectors during batch downloads (update all bookmarked mangas)
        this.suspendedConnectors = {};
        this.worker = setInterval( this.processQueue.bind( this ), 250 );
        this._loadFailedDownloads();
        this._loadSuspendedConnectors();
    }

    /**
     * Load the persisted failed download timestamps from the storage.
     */
    async _loadFailedDownloads() {
        try {
            let data = await Engine.Storage.loadConfig( 'downloadFailures' );
            if( data && typeof data === 'object' ) {
                this.failedDownloads = data;
            }
        } catch( error ) {
            // ignore loading errors and start with an empty failure list
        }
    }

    /**
     * Load the persisted suspended connectors from the storage.
     * If the storage does not exist yet, the default suspended connectors are seeded (one-time migration).
     */
    async _loadSuspendedConnectors() {
        try {
            let data = await Engine.Storage.loadConfig( 'suspendedConnectors' );
            if( !data || typeof data !== 'object' ) {
                throw new Error( 'Invalid suspended connectors storage!' );
            }
            this.suspendedConnectors = data;
        } catch( error ) {
            // the storage does not exist yet (or is invalid) => seed the default suspended connectors
            this.suspendedConnectors = JSON.parse( JSON.stringify( suspendedConnectorsSeed ) );
            this._saveSuspendedConnectors();
        }
        // notify the user interface that the suspended connectors are available
        document.dispatchEvent( new CustomEvent( EventListener.onSuspendedConnectorsChanged ) );
    }

    /**
     * Save the suspended connectors to the storage.
     */
    _saveSuspendedConnectors() {
        return Engine.Storage.saveConfig( 'suspendedConnectors', this.suspendedConnectors, 2 )
            .then( () => {} )
            .catch( () => {} );
    }

    /**
     * Resolve the suspension threshold in days from the settings (default: 30 days).
     */
    getSuspensionThresholdDays() {
        let thresholdDays = 30; // default safeguard
        if( Engine.Settings && Engine.Settings.failedConnectorThresholdDays && Engine.Settings.failedConnectorThresholdDays.value ) {
            let settingThresholdDays = parseInt( Engine.Settings.failedConnectorThresholdDays.value );
            if( !isNaN( settingThresholdDays ) && settingThresholdDays > 0 ) {
                thresholdDays = settingThresholdDays;
            }
        }
        return thresholdDays;
    }

    /**
     * Record a failed request for the given connector (e.g. a failed chapter download
     * or a chapter list which could not be loaded from the website).
     * The connector is suspended for batch downloads while it keeps failing without any
     * successful download for more than the configured threshold (default: 30 days).
     */
    recordConnectorFailure( connector ) {
        if( !connector || !connector.id ) {
            return;
        }
        let entry = this.suspendedConnectors[connector.id];
        if( !entry || typeof entry !== 'object' ) {
            entry = {};
            this.suspendedConnectors[connector.id] = entry;
        }
        // the failure streak starts with the first failure and ends with the next successful download
        if( typeof entry.failedSince !== 'number' ) {
            entry.failedSince = Date.now();
        }
        entry.lastFailedAt = Date.now();
        this._saveSuspendedConnectors();
    }

    /**
     * Record a successful request for the given connector (e.g. a completed chapter download).
     * A successful download ends the failure streak, so the connector is no longer suspended
     * (manually suspended connectors keep their suspension).
     */
    recordConnectorSuccess( connector ) {
        if( !connector || !connector.id ) {
            return;
        }
        let entry = this.suspendedConnectors[connector.id];
        if( entry && !entry.manual ) {
            delete this.suspendedConnectors[connector.id];
            this._saveSuspendedConnectors();
        }
    }

    /**
     * Suspend or activate the given connector manually.
     * Suspended connectors are skipped during batch downloads (update all bookmarked mangas),
     * but downloads of single series and individual chapter downloads are not affected.
     */
    setConnectorSuspended( connectorID, suspended ) {
        let entry = this.suspendedConnectors[connectorID];
        if( suspended ) {
            if( !entry || typeof entry !== 'object' ) {
                entry = {};
                this.suspendedConnectors[connectorID] = entry;
            }
            entry.manual = true;
        } else {
            if( !entry ) {
                return;
            }
            delete this.suspendedConnectors[connectorID];
        }
        this._saveSuspendedConnectors();
    }

    /**
     * Check if the given connector is suspended, either manually or by failing for a long time.
     */
    isConnectorSuspended( connectorID ) {
        let entry = this.suspendedConnectors ? this.suspendedConnectors[connectorID] : undefined;
        if( !entry || typeof entry !== 'object' ) {
            return false;
        }
        if( entry.manual ) {
            return true;
        }
        let failedSince = typeof entry.failedSince === 'number' ? entry.failedSince : 0;
        let thresholdMilliseconds = this.getSuspensionThresholdDays() * 24 * 60 * 60 * 1000;
        return Date.now() - failedSince > thresholdMilliseconds;
    }

    /**
     * Get the list of suspended connectors (including their labels and suspension reasons)
     * for display in the user interface.
     */
    getSuspendedConnectors() {
        let thresholdMilliseconds = this.getSuspensionThresholdDays() * 24 * 60 * 60 * 1000;
        let suspendedConnectors = [];
        for( let connectorID in this.suspendedConnectors ) {
            let entry = this.suspendedConnectors[connectorID];
            if( !entry || typeof entry !== 'object' ) {
                continue;
            }
            let autoSuspended = typeof entry.failedSince !== 'number' || Date.now() - entry.failedSince > thresholdMilliseconds;
            if( !entry.manual && !autoSuspended ) {
                // the connector is only tracked due to recent failures, but not suspended (yet)
                continue;
            }
            let connector = Engine.Connectors ? Engine.Connectors.find( c => c.id === connectorID ) : undefined;
            suspendedConnectors.push( {
                id: connectorID,
                label: connector ? connector.label : connectorID,
                manual: entry.manual === true,
                failedSince: entry.failedSince,
                lastFailedAt: entry.lastFailedAt
            } );
        }
        return suspendedConnectors;
    }

    /**
     * Build a unique key for the (connector, series, chapter) combination.
     */
    getDownloadKey( chapter ) {
        let manga = chapter ? chapter.manga : undefined;
        let connector = manga ? manga.connector : undefined;
        let seriesID = manga ? manga.id : 'unknown';
        let chapterID = chapter ? chapter.id : 'unknown';
        return `${connector ? connector.id : 'unknown' }::${seriesID}::${chapterID}`;
    }

    /**
     * Resolve the retry cooldown in days for the supplied chapter.
     * Precedence: series override -> connector (website) default -> global default (7 days).
     */
    getDownloadCooldownDays( chapter ) {
        let cooldownDays = 7; // default safeguard

        // series override (manga level) - if configured, it takes precedence over the defaults
        // (not yet exposed by the manga model, will be used once per series configuration is available)

        // connector (website) default
        if( chapter && chapter.manga && chapter.manga.connector && chapter.manga.connector.config && chapter.manga.connector.config['retryCooldownDays'] ) {
            let connectorCooldownDays = parseInt( chapter.manga.connector.config['retryCooldownDays'].value );
            if( !isNaN( connectorCooldownDays ) && connectorCooldownDays > 0 ) {
                cooldownDays = connectorCooldownDays;
            }
        }

        // global default
        if( Engine.Settings && Engine.Settings.retryCooldownDays && Engine.Settings.retryCooldownDays.value ) {
            let globalCooldownDays = parseInt( Engine.Settings.retryCooldownDays.value );
            if( !isNaN( globalCooldownDays ) && globalCooldownDays > 0 ) {
                cooldownDays = globalCooldownDays;
            }
        }

        return cooldownDays;
    }

    /**
     * Check if a chapter download failed recently and shall not be retried within the cooldown window.
     */
    hasRecentFailure( chapter, cooldownDays ) {
        if( !chapter ) {
            return false;
        }
        let resolvedCooldownDays = cooldownDays ? cooldownDays : this.getDownloadCooldownDays( chapter );
        let failedDownloads = this.failedDownloads ? this.failedDownloads : {};
        let downloadKey = this.getDownloadKey( chapter );
        if( !failedDownloads[ downloadKey ] ) {
            return false;
        }
        let elapsedMilliseconds = Date.now() - failedDownloads[ downloadKey ];
        let cooldownMilliseconds = ( resolvedCooldownDays ? resolvedCooldownDays : 7 ) * 24 * 60 * 60 * 1000;
        return elapsedMilliseconds < cooldownMilliseconds;
    }

    /**
     * Record a failed download attempt for the (connector, series, chapter) combination.
     */
    recordDownloadFailure( chapter ) {
        if( !chapter ) {
            return;
        }
        let downloadKey = this.getDownloadKey( chapter );
        this.failedDownloads[ downloadKey ] = Date.now();
        Engine.Storage.saveConfig( 'downloadFailures', this.failedDownloads, 2 )
            .then( () => {} )
            .catch( () => {} );
        // also track the failure on the connector level (used to suspend broken websites from batch downloads)
        if( chapter.manga && chapter.manga.connector ) {
            this.recordConnectorFailure( chapter.manga.connector );
        }
    }

    /**
     * Clear the recorded failure for the (connector, series, chapter) combination.
     */
    clearDownloadFailure( chapter ) {
        if( !chapter ) {
            return;
        }
        let downloadKey = this.getDownloadKey( chapter );
        delete this.failedDownloads[ downloadKey ];
        Engine.Storage.saveConfig( 'downloadFailures', this.failedDownloads, 2 )
            .then( () => {} )
            .catch( () => {} );
        // a successful download ends the failure streak of the connector (the website is reachable again)
        if( chapter.manga && chapter.manga.connector ) {
            this.recordConnectorSuccess( chapter.manga.connector );
        }
    }

    /**
     * Add a new job to the download queue.
     */
    addDownload( chapter ) {
        let manga = chapter.manga;
        let connector = manga.connector;

        if( !this.queue[connector.id] ) {
            this.queue[connector.id] = [];
            this.queue[connector.id].activeCount = 0;
        }
        // create a job for the chapter and add the job to the download queue (if not already exist)
        let job = new DownloadJob( chapter );
        let jobExist = this.queue[connector.id].find( ( item ) => {
            return job.isSame( item );
        });
        if( !jobExist ) {
            // cannot dispatch the same event twice => create new event
            job.addEventListener('updated', evt => this.dispatchEvent(new CustomEvent(evt.type, evt)));
            this.queue[connector.id].push( job );
            job.setStatus( statusDefinitions.queued );
        }
    }

    /**
     *
     */
    processQueue() {
        // find a connector in queue that has downloads available and is not locked
        for( let connectorID in this.queue ) {
            // check if queue is not empty, there are no active jobs for this connector and the connector is not locked internally through other requests
            if( this.queue[connectorID].length > 0 && this.queue[connectorID].activeCount < 1 && !this.queue[connectorID][0].chapter.manga.connector.isLocked ) {
                this.queue[connectorID].activeCount++;
                let job = this.queue[connectorID].shift();
                job.downloadPages( '', () => {
                    this.queue[connectorID].activeCount--;
                });
            }
        }
    }
}
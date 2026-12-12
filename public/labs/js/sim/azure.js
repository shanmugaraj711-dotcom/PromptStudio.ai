/* Azure: a subscription with resource groups, VMs, storage accounts, VNets,
   NSGs, AKS clusters, Key Vaults and RBAC role assignments, plus the az CLI
   with --query (JMESPath) and -o json|table|tsv|yaml|none. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;
  /* stderr, kept in order with stdout unless it is piped or redirected */
  function E(ctx, msg) { if (ctx.piped || ctx.errRedirected) ctx.err(msg); else ctx.out(msg, "err"); }

  var SIZES = { Standard_B1s: [1, 1, 0.0104], Standard_B1ms: [1, 2, 0.0207], Standard_B2s: [2, 4, 0.0416], Standard_B2ms: [2, 8, 0.0832], Standard_D2s_v5: [2, 8, 0.096], Standard_D4s_v5: [4, 16, 0.192], Standard_D8s_v5: [8, 32, 0.384], Standard_E4s_v5: [4, 32, 0.252], Standard_DS2_v2: [2, 7, 0.146], Standard_NC6s_v3: [6, 112, 3.06] };
  var IMAGES = { Ubuntu2404: "Canonical:ubuntu-24_04-lts:server:latest", Ubuntu2204: "Canonical:0001-com-ubuntu-server-jammy:22_04-lts-gen2:latest", Debian12: "Debian:debian-12:12-gen2:latest", Win2022Datacenter: "MicrosoftWindowsServer:WindowsServer:2022-datacenter-g2:latest", RHELRaw8LVMGen2: "RedHat:RHEL:8-lvm-gen2:latest" };
  var LOCATIONS = ["eastus", "eastus2", "westus2", "westus3", "centralus", "northeurope", "westeurope", "uksouth", "centralindia", "southindia", "southeastasia", "japaneast", "australiaeast"];
  var TAKEN_SA = { storage: 1, test: 1, mystorage: 1, data: 1, backup: 1, logs: 1, storageaccount: 1, mystorageaccount: 1, teststorage: 1, demo: 1 };
  var ROLES = ["Owner", "Contributor", "Reader", "Key Vault Secrets Officer", "Key Vault Secrets User", "Key Vault Administrator", "Storage Blob Data Contributor", "Storage Blob Data Reader", "Virtual Machine Contributor", "Azure Kubernetes Service Cluster User Role", "AcrPull", "AcrPush"];
  DA.azSizes = SIZES;

  function guid() { var h = DA.hex(32); return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20); }
  function Az(w) {
    this.w = w;
    this.loggedIn = false;
    this.user = { name: "student@academy.onmicrosoft.com", type: "user", id: "5f2c1a9e-7b44-4c1e-9d0a-3e5b7f1c2d11" };
    this.tenant = "72f988bf-86f1-41af-91ab-2d7cd011db47";
    this.subs = [
      { id: "8c3b2a1d-4e5f-4a6b-9c7d-0e1f2a3b4c5d", name: "Academy-Dev", isDefault: true, state: "Enabled" },
      { id: "1a2b3c4d-5e6f-4789-8abc-def012345678", name: "Academy-Prod", isDefault: false, state: "Enabled" }
    ];
    this.groups = {};
    this.vms = {};
    this.sas = {};
    this.vnets = {};
    this.nsgs = {};
    this.pips = {};
    this.aks = {};
    this.kvs = {};
    this.roles = [];
    this.defaults = {};
  }
  DA.sims.azure = { create: function (w) { return new Az(w); } };
  Az.prototype.sub = function () { return this.subs.filter(function (s) { return s.isDefault; })[0]; };
  Az.prototype.rid = function (g, type, name) { return "/subscriptions/" + this.sub().id + "/resourceGroups/" + g + (type ? "/providers/" + type + "/" + name : ""); };
  Az.prototype.inSub = function (o) { return o.sub === this.sub().id; };
  Az.prototype.findGroup = function (name) { var self = this; var k = Object.keys(this.groups).filter(function (g) { return g.toLowerCase() === String(name).toLowerCase() && self.inSub(self.groups[g]); })[0]; return k ? this.groups[k] : null; };
  Az.prototype.tick = function () {
    var self = this, changed = false;
    Object.keys(this.vms).forEach(function (k) {
      var v = self.vms[k], age = self.w.ticks - (v.since || 0);
      if (v.power === "VM starting" && age >= 2) { v.power = "VM running"; changed = true; }
      if (v.power === "VM stopping" && age >= 2) { v.power = "VM stopped"; changed = true; }
      if (v.power === "VM deallocating" && age >= 2) { v.power = "VM deallocated"; changed = true; }
    });
    if (changed) this.w.changed("azure");
  };
  Az.prototype.monthly = function () {
    var items = [], total = 0, self = this;
    function add(label, c) { items.push([label, c]); total += c; }
    Object.keys(this.vms).forEach(function (k) {
      var v = self.vms[k];
      if (!self.inSub(v)) return;
      var price = (SIZES[v.size] || [0, 0, 0.05])[2] * 730;
      if (v.power === "VM deallocated") add("Disk of deallocated VM " + v.name, 2.4);
      else add("VM " + v.name + " (" + v.size + ")" + (v.power === "VM stopped" ? " — stopped but still allocated!" : ""), price + 2.4);
      if (v.pip) add("Public IP " + v.name + "PublicIP", 3.65);
    });
    Object.keys(this.sas).forEach(function (k) { var s = self.sas[k]; if (!self.inSub(s)) return; var n = 0; Object.keys(s.containers).forEach(function (c) { n += Object.keys(s.containers[c].blobs).length; }); add("Storage " + s.name, 0.05 + n * 0.002); });
    Object.keys(this.aks).forEach(function (k) { var a = self.aks[k]; if (!self.inSub(a)) return; add("AKS " + a.name + " — " + a.nodeCount + " × " + a.vmSize + " nodes", a.nodeCount * SIZES[a.vmSize][2] * 730); });
    Object.keys(this.kvs).forEach(function (k) { if (self.inSub(self.kvs[k])) add("Key Vault " + self.kvs[k].name, 0.15); });
    return { items: items, total: total };
  };
  function inGroupOf(az, coll, g) { return Object.keys(coll).map(function (k) { return coll[k]; }).filter(function (r) { return az.inSub(r) && (!g || r.group.toLowerCase() === g.toLowerCase()); }); }

  /* ------------------------------------------------- argument parsing */
  var VALUE_FLAGS = ["-n", "--name", "-g", "--resource-group", "-l", "--location", "--image", "--size", "--admin-username", "--admin-password", "--subscription", "-s", "-o", "--output", "--query", "--sku", "--kind", "--account-name", "--container-name", "-c", "-f", "--file", "--address-prefix", "--address-prefixes", "--subnet-name", "--subnet-prefix", "--subnet-prefixes", "--vnet-name", "--nsg-name", "--nsg", "--priority", "--destination-port-ranges", "--destination-port-range", "--source-address-prefixes", "--source-address-prefix", "--access", "--protocol", "--direction", "--port", "--node-count", "--node-vm-size", "--kubernetes-version", "--vault-name", "--value", "--assignee", "--role", "--scope", "--auth-mode", "--public-ip-address", "--public-ip-sku", "--nsg-rule", "--tags", "--min-count", "--max-count", "--subnet", "--ids", "--retention-days", "--encryption-services", "--min-tls-version", "--allow-blob-public-access", "--public-access", "--https-only", "--description", "--enable-rbac-authorization", "--os-disk-size-gb", "--zone", "--content-type", "--file-path", "--expires", "--attach-acr", "--network-plugin", "--network-security-group", "--set", "--source", "--destination", "--account-key", "--connection-string", "--sas-token", "--min-nodes", "--max-nodes"];
  function parse(args) {
    var f = DA.flags(args, { values: VALUE_FLAGS });
    // --tags takes many space-separated k=v values
    var ti = args.indexOf("--tags");
    if (ti >= 0) { var tags = {}; for (var i = ti + 1; i < args.length && args[i][0] !== "-"; i++) { var kv = args[i].split("="); tags[kv[0]] = kv.slice(1).join("="); } f.tags = tags; }
    var pi = args.indexOf("--destination-port-ranges");
    if (pi >= 0) { var ports = []; for (var j = pi + 1; j < args.length && args[j][0] !== "-"; j++) ports.push(args[j]); f.ports = ports; }
    var si = args.indexOf("--source-address-prefixes");
    if (si >= 0) { var src = []; for (var k = si + 1; k < args.length && args[k][0] !== "-"; k++) src.push(args[k]); f.srcs = src; }
    f.n = f.get("-n", "--name"); f.g = f.get("-g", "--resource-group"); f.l = f.get("-l", "--location"); f.raw = args;
    return f;
  }
  function Fail(code, msg) { this.code = code; this.msg = msg; }
  function fail(msg, code) { throw new Fail(code == null ? 1 : code, msg); }
  function need(f, flag, label) {
    var v = flag === "-n" ? f.n : flag === "-g" ? f.g : f.get(flag);
    if (v === undefined || v === true) fail("the following arguments are required: " + (label || flag), 2);
    return v;
  }

  /* ------------------------------------------------- output */
  function emit(ctx, data, f, tableCols) {
    var q = f.get("--query"), fmt = f.get("-o", "--output") || ctx.world.azure.defaults.output || "json";
    if (q) {
      try { data = DA.jmespath(data, q); }
      catch (e) { E(ctx, "argument --query: invalid jmespath_type value: " + JSON.stringify(q) + "\n  (" + (e.message || e) + ")"); return 2; }
      tableCols = null;
    }
    if (fmt === "none") return 0;
    if (data === undefined) return 0;
    if (fmt === "json" || fmt === "jsonc") { ctx.out(JSON.stringify(data, null, 2)); return 0; }
    if (fmt === "tsv") { ctx.out(DA.tsv(data)); return 0; }
    if (fmt === "yaml" || fmt === "yamlc") { ctx.out(DA.toYaml(data, 0).replace(/\n$/, "")); return 0; }
    if (fmt === "table") { if (data === null) return 0; ctx.out(DA.azTable(data, tableCols)); return 0; }
    E(ctx, "az: error: argument --output/-o: invalid choice: '" + fmt + "' (choose from 'json', 'jsonc', 'none', 'table', 'tsv', 'yaml', 'yamlc')");
    return 2;
  }

  /* ------------------------------------------------- JSON shapes */
  function groupJson(az, g) { return { id: az.rid(g.name), location: g.location, managedBy: null, name: g.name, properties: { provisioningState: "Succeeded" }, tags: Object.keys(g.tags).length ? g.tags : null, type: "Microsoft.Resources/resourceGroups" }; }
  function vmJson(az, v, details) {
    var o = { id: az.rid(v.group, "Microsoft.Compute/virtualMachines", v.name), location: v.location, name: v.name, resourceGroup: v.group, tags: Object.keys(v.tags).length ? v.tags : null, type: "Microsoft.Compute/virtualMachines",
      hardwareProfile: { vmSize: v.size }, osProfile: { adminUsername: v.admin, computerName: v.name, linuxConfiguration: v.windows ? null : { disablePasswordAuthentication: !v.password } },
      storageProfile: { imageReference: { offer: v.image.split(":")[1], publisher: v.image.split(":")[0], sku: v.image.split(":")[2], version: "latest" }, osDisk: { diskSizeGb: v.disk, osType: v.windows ? "Windows" : "Linux" } },
      provisioningState: "Succeeded", vmId: v.vmId };
    if (details) { o.powerState = v.power; o.publicIps = v.pip && v.power !== "VM deallocated" ? v.pip : ""; o.privateIps = v.ip; o.fqdns = ""; }
    return o;
  }
  function saJson(az, s) { return { id: az.rid(s.group, "Microsoft.Storage/storageAccounts", s.name), kind: s.kind, location: s.location, name: s.name, resourceGroup: s.group, sku: { name: s.sku, tier: /Premium/.test(s.sku) ? "Premium" : "Standard" }, primaryEndpoints: { blob: "https://" + s.name + ".blob.core.windows.net/", web: "https://" + s.name + ".z13.web.core.windows.net/" }, allowBlobPublicAccess: s.publicAccess, minimumTlsVersion: s.tls, enableHttpsTrafficOnly: true, provisioningState: "Succeeded", statusOfPrimary: "available", tags: s.tags }; }
  function nsgRuleJson(r) { return { name: r.name, priority: r.priority, direction: r.direction, access: r.access, protocol: r.protocol, sourceAddressPrefix: r.src, sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: r.port, provisioningState: "Succeeded" }; }
  function aksJson(az, a) { return { id: az.rid(a.group, "Microsoft.ContainerService/managedClusters", a.name), location: a.location, name: a.name, resourceGroup: a.group, kubernetesVersion: a.version, currentKubernetesVersion: a.version, dnsPrefix: a.name + "-" + a.group.slice(0, 10) + "-" + az.sub().id.slice(0, 6), fqdn: a.fqdn, nodeResourceGroup: "MC_" + a.group + "_" + a.name + "_" + a.location, provisioningState: "Succeeded", powerState: { code: "Running" }, agentPoolProfiles: [{ name: "nodepool1", count: a.nodeCount, vmSize: a.vmSize, osType: "Linux", mode: "System", enableAutoScaling: !!a.autoscale, minCount: a.autoscale ? a.autoscale[0] : null, maxCount: a.autoscale ? a.autoscale[1] : null }], networkProfile: { networkPlugin: "azure", serviceCidr: "10.0.0.0/16", dnsServiceIp: "10.0.0.10" } }; }
  function kvJson(az, k) { return { id: az.rid(k.group, "Microsoft.KeyVault/vaults", k.name), location: k.location, name: k.name, resourceGroup: k.group, properties: { vaultUri: "https://" + k.name + ".vault.azure.net/", enableRbacAuthorization: true, enableSoftDelete: true, softDeleteRetentionInDays: 90, sku: { family: "A", name: "standard" }, tenantId: az.tenant } }; }

  function locationOk(l) { if (LOCATIONS.indexOf(String(l).toLowerCase().replace(/\s/g, "")) < 0) fail("(LocationNotAvailableForResourceGroup) The provided location '" + l + "' is not available for resource group. List of available regions is '" + LOCATIONS.join(",") + "'."); return String(l).toLowerCase().replace(/\s/g, ""); }
  function needGroup(az, g) { if (!g) fail("the following arguments are required: --resource-group/-g", 2); var grp = az.findGroup(g); if (!grp) fail("(ResourceGroupNotFound) Resource group '" + g + "' could not be found.\nCode: ResourceGroupNotFound\nMessage: Resource group '" + g + "' could not be found.\n  Hint: create it first:  az group create -n " + g + " -l eastus"); return grp; }
  function key(g, n) { return g.toLowerCase() + "/" + n.toLowerCase(); }
  function hasRole(az, scopeId, roles) {
    return az.roles.some(function (r) { return r.principal === az.user.name && roles.indexOf(r.role) >= 0 && scopeId.toLowerCase().indexOf(r.scope.toLowerCase()) === 0; });
  }

  /* ================================================= command handlers */
  var H = {};
  H.account = function (f, ctx, az, op) {
    if (op === "show") return emit(ctx, (function (s) { return { environmentName: "AzureCloud", homeTenantId: az.tenant, id: s.id, isDefault: true, name: s.name, state: s.state, tenantId: az.tenant, user: az.user }; })(az.sub()), f, [["EnvironmentName", "environmentName"], ["IsDefault", "isDefault"], ["Name", "name"], ["State", "state"], ["TenantId", "tenantId"]]);
    if (op === "list") return emit(ctx, az.subs.map(function (s) { return { cloudName: "AzureCloud", id: s.id, isDefault: s.isDefault, name: s.name, state: s.state, tenantId: az.tenant, user: az.user }; }), f, [["Name", "name"], ["CloudName", "cloudName"], ["SubscriptionId", "id"], ["TenantId", "tenantId"], ["State", "state"], ["IsDefault", "isDefault"]]);
    if (op === "set") {
      var want = need(f, "--subscription", "--name/-n/--subscription/-s") ;
      var s = az.subs.filter(function (x) { return x.id === want || x.name.toLowerCase() === String(want).toLowerCase(); })[0];
      if (!s) fail("The subscription of '" + want + "' doesn't exist in cloud 'AzureCloud'.");
      az.subs.forEach(function (x) { x.isDefault = x === s; });
      az.w.changed("azure"); return 0;
    }
    fail("'" + op + "' is misspelled or not recognized by the system.\n  Try: az account show | list | set --subscription NAME", 2);
  };
  H.group = function (f, ctx, az, op) {
    if (op === "create") {
      var n = need(f, "-n", "--name/-n"), l = locationOk(need(f, "-l", "--location/-l"));
      if (!/^[-\w._()]{1,90}$/.test(n) || /\.$/.test(n)) fail("(InvalidResourceGroup) The provided resource group name '" + n + "' has these invalid characters: ' '. The name can only be a letter, digit, '-', '.', '(', ')' or '_'.");
      var g = az.findGroup(n);
      if (g) { if (f.tags) g.tags = f.tags; return emit(ctx, groupJson(az, g), f); }
      g = az.groups[n] = { name: n, location: l, tags: f.tags || {}, sub: az.sub().id, created: az.w.ticks };
      az.w.changed("azure");
      return emit(ctx, groupJson(az, g), f, [["Location", "location"], ["Name", "name"]]);
    }
    if (op === "list") return emit(ctx, Object.keys(az.groups).map(function (k) { return az.groups[k]; }).filter(function (g) { return az.inSub(g); }).map(function (g) { return groupJson(az, g); }), f, [["Name", "name"], ["Location", "location"], ["Status", "properties.provisioningState"]]);
    if (op === "show") return emit(ctx, groupJson(az, needGroup(az, f.n || f.g)), f, [["Location", "location"], ["Name", "name"]]);
    if (op === "exists") { ctx.out(az.findGroup(f.n || f.g) ? "true" : "false"); return 0; }
    if (op === "update") { var gu = needGroup(az, f.n || f.g); if (f.tags) gu.tags = f.tags; var set = f.get("--set"); if (set) { var m = /tags\.(\w+)=(.*)/.exec(set); if (m) gu.tags[m[1]] = m[2]; } az.w.changed("azure"); return emit(ctx, groupJson(az, gu), f); }
    if (op === "delete") {
      var gd = needGroup(az, f.n || f.g);
      var doDel = function () {
        var gn = gd.name.toLowerCase();
        [az.vms, az.sas, az.vnets, az.nsgs, az.aks, az.kvs, az.pips].forEach(function (coll) { Object.keys(coll).forEach(function (k) { if (coll[k].group.toLowerCase() === gn && az.inSub(coll[k])) { if (coll === az.aks) DA.k8sDropCluster && DA.k8sDropCluster(az.w, coll[k].name); if (coll === az.kvs) az.deletedKvs = (az.deletedKvs || []).concat([coll[k]]); delete coll[k]; } }); });
        az.roles = az.roles.filter(function (r) { return r.scope.toLowerCase().indexOf(az.rid(gd.name).toLowerCase()) !== 0; });
        delete az.groups[gd.name];
        az.w.changed("azure");
      };
      if (f.has("--yes", "-y")) { doDel(); return 0; }
      var count = [az.vms, az.sas, az.vnets, az.nsgs, az.aks, az.kvs].reduce(function (s, coll) { return s + inGroupOf(az, coll, gd.name).length; }, 0);
      az.w.pending = { prompt: "Are you sure you want to perform this operation? (y/n): ", fn: function (ans, pctx) { if (/^y(es)?$/i.test(ans.trim())) { doDel(); pctx.out("(deleted resource group " + gd.name + " and its " + count + " resource" + (count === 1 ? "" : "s") + ")", "dim"); } else pctx.out("Operation cancelled.", "dim"); } };
      return 0;
    }
    fail("'" + op + "' is misspelled or not recognized by the system.\n  Try: az group create | list | show | delete | exists | update", 2);
  };
  H.vm = function (f, ctx, az, op, rest) {
    var w = az.w;
    function findVm(g, n) { var v = az.vms[key(g, n)]; if (!v || !az.inSub(v)) fail("(ResourceNotFound) The Resource 'Microsoft.Compute/virtualMachines/" + n + "' under resource group '" + g + "' was not found. For more details please go to https://aka.ms/ARMResourceNotFoundFix"); return v; }
    if (op === "list-sizes") { var l = f.l || "eastus"; return emit(ctx, Object.keys(SIZES).map(function (s) { return { name: s, numberOfCores: SIZES[s][0], memoryInMb: SIZES[s][1] * 1024, maxDataDiskCount: 4, osDiskSizeInMb: 1047552, resourceDiskSizeInMb: 4096, location: l }; }), f, [["MaxDataDiskCount", "maxDataDiskCount"], ["MemoryInMb", "memoryInMb"], ["Name", "name"], ["NumberOfCores", "numberOfCores"]]); }
    if (op === "image" && rest[0] === "list") return emit(ctx, Object.keys(IMAGES).map(function (a) { var p = IMAGES[a].split(":"); return { architecture: "x64", offer: p[1], publisher: p[0], sku: p[2], urn: IMAGES[a], urnAlias: a, version: "latest" }; }), f, [["Architecture", "architecture"], ["Offer", "offer"], ["Publisher", "publisher"], ["Sku", "sku"], ["Urn", "urn"], ["UrnAlias", "urnAlias"], ["Version", "version"]]);
    if (op === "list") {
      var list = inGroupOf(az, az.vms, f.g).map(function (v) { return vmJson(az, v, f.has("-d", "--show-details")); });
      return emit(ctx, list, f, f.has("-d", "--show-details") ? [["Name", "name"], ["ResourceGroup", "resourceGroup"], ["PowerState", "powerState"], ["PublicIps", "publicIps"], ["Location", "location"]] : [["Name", "name"], ["ResourceGroup", "resourceGroup"], ["Location", "location"]]);
    }
    if (op === "create") {
      var g = needGroup(az, f.g), n = need(f, "-n", "--name/-n"), img = need(f, "--image", "--image"), size = f.get("--size") || "Standard_DS1_v2";
      if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(n)) fail("(InvalidParameter) The value of parameter osProfile.computerName is invalid. A Linux VM name may contain letters, numbers and hyphens only, up to 64 characters.");
      if (az.vms[key(g.name, n)]) fail("(PropertyChangeNotAllowed) A VM named '" + n + "' already exists in resource group '" + g.name + "'.");
      var urn = IMAGES[img] || (/:/.test(img) ? img : null);
      if (!urn) fail("Invalid image \"" + img + "\". Use a valid image URN, custom image name, custom image id, VHD blob URI, or pick an image from ['" + Object.keys(IMAGES).join("', '") + "'].\n  Hint: list them with  az vm image list -o table");
      if (size === "Standard_DS1_v2") size = "Standard_DS1_v2";
      if (!SIZES[size] && size !== "Standard_DS1_v2") fail("(InvalidParameter) The requested VM size " + size + " is not available in location '" + (f.l || g.location) + "'.\n  Hint: see sizes with  az vm list-sizes -l " + g.location + " -o table");
      if (!SIZES[size]) SIZES[size] = [1, 3.5, 0.073];
      var win = /Win/.test(urn);
      var pw = f.get("--admin-password");
      if (win && !pw) fail("--admin-password is required for Windows VMs");
      if (!win && !f.has("--generate-ssh-keys", "--ssh-key-values") && !pw) fail("An RSA key file or key value must be supplied to SSH Key Value. You can use --generate-ssh-keys to let CLI generate one for you");
      if (pw && (pw.length < 12 || !(/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw)))) fail("The password length must be between 12 and 123. Password must have the 3 of the following: 1 lower case character, 1 upper case character, 1 number and 1 special character.");
      if (f.has("--generate-ssh-keys") && !w.fs.exists(w.env.HOME + "/.ssh/id_rsa.pub")) { w.fs.mkdirp(w.env.HOME + "/.ssh", w.user); w.fs.write(w.env.HOME + "/.ssh/id_rsa", "-----BEGIN OPENSSH PRIVATE KEY-----\n(simulated)\n-----END OPENSSH PRIVATE KEY-----\n", { mode: 384 }); w.fs.write(w.env.HOME + "/.ssh/id_rsa.pub", "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQ " + w.user + "@" + w.host + "\n"); ctx.out("SSH key files '" + w.env.HOME + "/.ssh/id_rsa' and '" + w.env.HOME + "/.ssh/id_rsa.pub' have been generated under ~/.ssh to allow SSH access to the VM. If using machines without permanent storage, back up your keys to a safe location.", "warn"); }
      var noPip = f.get("--public-ip-address") === "" || f.get("--public-ip-address") === '""';
      var v = az.vms[key(g.name, n)] = { name: n, group: g.name, location: f.l ? locationOk(f.l) : g.location, size: size, image: urn, windows: win, admin: f.get("--admin-username") || "azureuser", password: !!pw, power: "VM running", since: w.ticks, ip: "10.0.0." + (4 + Object.keys(az.vms).length), pip: noPip ? null : "20." + (40 + Math.floor(Math.random() * 180)) + "." + Math.floor(Math.random() * 250) + "." + Math.floor(Math.random() * 250), tags: f.tags || {}, sub: az.sub().id, vmId: guid(), disk: win ? 127 : 30 };
      var nsgName = n + "NSG", rule = f.get("--nsg-rule") || (win ? "RDP" : "SSH");
      if (!f.get("--nsg")) {
        az.nsgs[key(g.name, nsgName)] = { name: nsgName, group: g.name, location: v.location, sub: az.sub().id, rules: rule === "NONE" ? [] : [{ name: "default-allow-" + (rule === "RDP" ? "rdp" : "ssh"), priority: 1000, direction: "Inbound", access: "Allow", protocol: "Tcp", src: "*", port: rule === "RDP" ? "3389" : "22" }] };
        v.nsg = nsgName;
      } else v.nsg = f.get("--nsg");
      if (!az.vnets[key(g.name, n + "VNET")] && !f.get("--vnet-name")) az.vnets[key(g.name, n + "VNET")] = { name: n + "VNET", group: g.name, location: v.location, prefix: "10.0.0.0/16", subnets: [{ name: n + "Subnet", prefix: "10.0.0.0/24", nsg: null }], sub: az.sub().id };
      v.vnet = f.get("--vnet-name") || n + "VNET";
      w.changed("azure");
      if (!f.has("--no-wait")) ctx.out("Starting Build", "dim");
      if (rule !== "NONE" && !f.get("--nsg")) ctx.out("WARNING: Consider using a more secure option: the default rule opens port " + (rule === "RDP" ? "3389 (RDP)" : "22 (SSH)") + " to the whole internet. Lock it to your IP:  az network nsg rule update ... --source-address-prefixes YOUR.IP/32", "warn");
      return emit(ctx, { fqdns: "", id: az.rid(g.name, "Microsoft.Compute/virtualMachines", n), location: v.location, macAddress: "00-0D-3A-" + DA.hex(2).toUpperCase() + "-" + DA.hex(2).toUpperCase() + "-" + DA.hex(2).toUpperCase(), powerState: "VM running", privateIpAddress: v.ip, publicIpAddress: v.pip || "", resourceGroup: g.name, zones: "" }, f);
    }
    var g2 = f.g, n2 = f.n;
    if (["show", "start", "stop", "deallocate", "restart", "delete", "resize", "open-port", "get-instance-view", "update"].indexOf(op) >= 0) {
      if (!g2 || !n2) { var ids = f.get("--ids"); if (ids) { var m = /resourceGroups\/([^/]+)\/.*virtualMachines\/([^/\s]+)/.exec(ids); if (m) { g2 = m[1]; n2 = m[2]; } } }
      needGroup(az, g2); if (!n2) fail("the following arguments are required: --name/-n", 2);
      var vm = findVm(g2, n2);
      switch (op) {
        case "show": return emit(ctx, vmJson(az, vm, f.has("-d", "--show-details")), f, [["Name", "name"], ["ResourceGroup", "resourceGroup"], ["Location", "location"]]);
        case "get-instance-view": return emit(ctx, Object.assign(vmJson(az, vm), { instanceView: { statuses: [{ code: "ProvisioningState/succeeded", displayStatus: "Provisioning succeeded" }, { code: "PowerState/" + vm.power.replace("VM ", ""), displayStatus: vm.power }] } }), f);
        case "start": if (vm.power === "VM running") return 0; vm.power = "VM starting"; vm.since = w.ticks; w.changed("azure"); return 0;
        case "stop":
          vm.power = "VM stopping"; vm.since = w.ticks; w.changed("azure");
          ctx.out("WARNING: Virtual machine '" + vm.name + "' will continue to be billed. To deallocate a virtual machine, run: az vm deallocate.", "warn");
          return 0;
        case "deallocate": vm.power = "VM deallocating"; vm.since = w.ticks; w.changed("azure"); return 0;
        case "restart": vm.power = "VM starting"; vm.since = w.ticks; w.changed("azure"); return 0;
        case "resize": {
          var ns = need(f, "--size", "--size");
          if (!SIZES[ns]) fail("(InvalidParameter) The requested VM size " + ns + " is not available in the current region.\n  Hint: az vm list-vm-resize-options -g " + vm.group + " -n " + vm.name + " -o table");
          if (vm.power !== "VM deallocated" && SIZES[ns][2] > SIZES[vm.size][2] * 6) fail("(AllocationFailed) Allocation failed. The VM size " + ns + " is not available on the current hardware cluster. Deallocate the VM first, then resize:  az vm deallocate ...");
          vm.size = ns; if (vm.power === "VM running") { vm.power = "VM starting"; vm.since = w.ticks; }
          w.changed("azure"); return emit(ctx, vmJson(az, vm), f);
        }
        case "update": if (f.get("--set")) { var sm = /tags\.(\w+)=(.*)/.exec(f.get("--set")); if (sm) vm.tags[sm[1]] = sm[2]; } w.changed("azure"); return emit(ctx, vmJson(az, vm), f);
        case "open-port": {
          var port = need(f, "--port", "--port"), nsg = az.nsgs[key(vm.group, vm.nsg)], pri = parseInt(f.get("--priority") || "900", 10);
          if (nsg.rules.some(function (r) { return r.priority === pri; })) fail("(SecurityRuleConflict) Security rule open-port-" + port + " conflicts with rule " + nsg.rules.filter(function (r) { return r.priority === pri; })[0].name + ". Rules cannot have the same Priority and Direction.\n  Hint: pass a different --priority, e.g. --priority " + (pri + 10));
          nsg.rules.push({ name: "open-port-" + port, priority: pri, direction: "Inbound", access: "Allow", protocol: "*", src: "*", port: String(port) });
          w.changed("azure"); return emit(ctx, { name: nsg.name, securityRules: nsg.rules.map(nsgRuleJson) }, f);
        }
        case "delete": {
          var del = function () { delete az.vms[key(vm.group, vm.name)]; w.changed("azure"); };
          if (f.has("--yes", "-y")) { del(); return 0; }
          w.pending = { prompt: "Are you sure you want to perform this operation? (y/n): ", fn: function (ans, pctx) { if (/^y/i.test(ans.trim())) { del(); } else pctx.out("Operation cancelled.", "dim"); } };
          return 0;
        }
      }
    }
    if (op === "list-vm-resize-options") { needGroup(az, f.g); findVm(f.g, f.n); return emit(ctx, Object.keys(SIZES).map(function (s) { return { name: s, numberOfCores: SIZES[s][0], memoryInMb: SIZES[s][1] * 1024 }; }), f, [["Name", "name"], ["NumberOfCores", "numberOfCores"], ["MemoryInMb", "memoryInMb"]]); }
    fail("'" + op + "' is misspelled or not recognized by the system.\n  Try: az vm create | list | show | start | stop | deallocate | resize | delete | open-port | list-sizes", 2);
  };
  H.storage = function (f, ctx, az, op, rest) {
    var w = az.w;
    function acct(name) { var s = Object.keys(az.sas).map(function (k) { return az.sas[k]; }).filter(function (x) { return x.name === name && az.inSub(x); })[0]; if (!s) fail("The specified account '" + name + "' was not found or you don't have access to it.\n  Hint: list your accounts with  az storage account list -o table"); return s; }
    function dataAuth(s, write) {
      if (f.get("--auth-mode") === "login") {
        var roles = write ? ["Storage Blob Data Contributor", "Owner"] : ["Storage Blob Data Contributor", "Storage Blob Data Reader", "Owner"];
        if (!hasRole(az, az.rid(s.group, "Microsoft.Storage/storageAccounts", s.name), roles)) fail("You do not have the required permissions needed to perform this operation.\nDepending on your operation, you may need to be assigned one of the following roles:\n    \"Storage Blob Data Owner\"\n    \"Storage Blob Data Contributor\"\n    \"Storage Blob Data Reader\"\n\nIf you want to use the old authentication method and allow querying for the right account key, please use the \"--auth-mode\" parameter and \"key\" value.");
      } else if (!f.has("--account-key") && !f.has("--connection-string") && !f.has("--sas-token")) ctx.out("\nThere are no credentials provided in your command and environment, we will query for account key for your storage account.\nIt is recommended to provide --connection-string, --account-key or --sas-token in your command as credentials.\n\nYou also can add `--auth-mode login` in your command to use Azure Active Directory (Azure AD) for authorization if your login account is assigned required RBAC roles.", "warn");
    }
    if (op === "account") {
      var sub = rest[0];
      if (sub === "check-name") { var nm = need(f, "-n", "--name/-n"), ok = /^[a-z0-9]{3,24}$/.test(nm) && !TAKEN_SA[nm] && !az.sas[nm]; return emit(ctx, { message: ok ? null : /^[a-z0-9]{3,24}$/.test(nm) ? "The storage account named " + nm + " is already taken." : nm + " is not a valid storage account name. Storage account name must be between 3 and 24 characters in length and use numbers and lower-case letters only.", nameAvailable: ok, reason: ok ? null : /^[a-z0-9]{3,24}$/.test(nm) ? "AlreadyExists" : "AccountNameInvalid" }, f); }
      if (sub === "create") {
        var g = needGroup(az, f.g), n = need(f, "-n", "--name/-n");
        if (!/^[a-z0-9]{3,24}$/.test(n)) fail("(AccountNameInvalid) " + n + " is not a valid storage account name. Storage account name must be between 3 and 24 characters in length and use numbers and lower-case letters only.");
        if (TAKEN_SA[n] || (az.sas[n] && az.sas[n].group !== g.name)) fail("(StorageAccountAlreadyTaken) The storage account named " + n + " is already taken.\n  Hint: storage account names are global across ALL of Azure. Add something unique, e.g. " + n + DA.rid(4).replace(/[^a-z0-9]/g, "x"));
        var sku = f.get("--sku") || "Standard_RAGRS";
        if (["Standard_LRS", "Standard_GRS", "Standard_RAGRS", "Standard_ZRS", "Premium_LRS", "Standard_GZRS"].indexOf(sku) < 0) fail("argument --sku: invalid choice: '" + sku + "' (choose from 'Premium_LRS', 'Premium_ZRS', 'Standard_GRS', 'Standard_GZRS', 'Standard_LRS', 'Standard_RAGRS', 'Standard_RAGZRS', 'Standard_ZRS')", 2);
        az.sas[n] = { name: n, group: g.name, location: f.l ? locationOk(f.l) : g.location, sku: sku, kind: f.get("--kind") || "StorageV2", containers: {}, publicAccess: f.get("--allow-blob-public-access") === "true", tls: f.get("--min-tls-version") || "TLS1_0", tags: f.tags || {}, sub: az.sub().id };
        w.changed("azure");
        return emit(ctx, saJson(az, az.sas[n]), f);
      }
      if (sub === "list") return emit(ctx, inGroupOf(az, az.sas, f.g).map(function (s) { return saJson(az, s); }), f, [["AccessTier", "accessTier"], ["Kind", "kind"], ["Location", "location"], ["Name", "name"], ["ResourceGroup", "resourceGroup"], ["Sku", "sku.name"]]);
      if (sub === "show") return emit(ctx, saJson(az, acct(need(f, "-n", "--name/-n"))), f);
      if (sub === "update") { var su = acct(need(f, "-n", "--name/-n")); if (f.get("--allow-blob-public-access")) su.publicAccess = f.get("--allow-blob-public-access") === "true"; if (f.get("--min-tls-version")) su.tls = f.get("--min-tls-version"); w.changed("azure"); return emit(ctx, saJson(az, su), f); }
      if (sub === "keys" && rest[1] === "list") { acct(f.get("--account-name") || f.n); return emit(ctx, [{ keyName: "key1", permissions: "FULL", value: DA.rid(40) + "==" }, { keyName: "key2", permissions: "FULL", value: DA.rid(40) + "==" }], f, [["KeyName", "keyName"], ["Permissions", "permissions"], ["Value", "value"]]); }
      if (sub === "show-connection-string") { var sc = acct(need(f, "-n", "--name/-n")); return emit(ctx, { connectionString: "DefaultEndpointsProtocol=https;EndpointSuffix=core.windows.net;AccountName=" + sc.name + ";AccountKey=" + DA.rid(40) + "==" }, f); }
      if (sub === "delete") { var sd = acct(need(f, "-n", "--name/-n")); if (!f.has("--yes", "-y")) { w.pending = { prompt: "Are you sure you want to perform this operation? (y/n): ", fn: function (ans) { if (/^y/i.test(ans.trim())) { delete az.sas[sd.name]; w.changed("azure"); } } }; return 0; } delete az.sas[sd.name]; w.changed("azure"); return 0; }
      fail("Try: az storage account create | list | show | update | keys list | show-connection-string | check-name | delete", 2);
    }
    if (op === "container") {
      var s = acct(need(f, "--account-name", "--account-name")), sub2 = rest[0];
      dataAuth(s, sub2 === "create" || sub2 === "delete");
      if (sub2 === "create") {
        var cn = need(f, "-n", "--name/-n");
        if (!/^[a-z0-9](?!.*--)[a-z0-9-]{1,61}[a-z0-9]$/.test(cn)) fail("Container name must be 3-63 characters: lowercase letters, numbers and hyphens, starting with a letter or number.");
        var pub = f.get("--public-access");
        if (pub && pub !== "off" && !s.publicAccess) fail("Public access is not permitted on this storage account.\nRequestId:" + guid() + "\nErrorCode: PublicAccessNotPermitted\n  (Good! That's the safe default. Public blobs are how data leaks happen.)");
        if (s.containers[cn]) { ctx.out(JSON.stringify({ created: false }, null, 2)); return 0; }
        s.containers[cn] = { blobs: {}, public: pub && pub !== "off" ? pub : null };
        w.changed("azure"); return emit(ctx, { created: true }, f);
      }
      if (sub2 === "list") return emit(ctx, Object.keys(s.containers).map(function (c) { return { name: c, properties: { publicAccess: s.containers[c].public, lastModified: "2026-12-12T09:30:01+00:00" } }; }), f, [["Name", "name"], ["Lease Status", "properties.leaseStatus"], ["Last Modified", "properties.lastModified"]]);
      if (sub2 === "delete") { delete s.containers[need(f, "-n", "--name/-n")]; w.changed("azure"); return emit(ctx, { deleted: true }, f); }
      fail("Try: az storage container create | list | delete", 2);
    }
    if (op === "blob") {
      var sa = acct(need(f, "--account-name", "--account-name")), sub3 = rest[0], dflag = f.raw.indexOf("-d") >= 0 ? f.raw[f.raw.indexOf("-d") + 1] : null, cn2 = f.get("-c", "--container-name") || (sub3 === "upload-batch" ? f.get("--destination") || dflag : null);
      dataAuth(sa, sub3 === "upload" || sub3 === "delete" || sub3 === "upload-batch");
      var c = sa.containers[cn2];
      if (!cn2) fail("the following arguments are required: --container-name/-c", 2);
      if (!c) fail("The specified container does not exist.\nRequestId:" + guid() + "\nErrorCode:ContainerNotFound\n  Hint: az storage container create -n " + cn2 + " --account-name " + sa.name);
      if (sub3 === "upload") {
        var file = need(f, "-f", "--file/-f"), node = w.fs.get(w.abs(file)), bn = f.n || file.split("/").pop();
        if (!node || node.type !== "file") fail("[Errno 2] No such file or directory: '" + file + "'");
        if (c.blobs[bn] != null && !f.has("--overwrite")) fail("The specified blob already exists.\nRequestId:" + guid() + "\nErrorCode:BlobAlreadyExists\n  Hint: add --overwrite to replace it");
        c.blobs[bn] = node.content; w.changed("azure");
        ctx.out("Finished[#############################################################]  100.0000%", "dim");
        return emit(ctx, { client_request_id: guid(), etag: "\"0x8DD" + DA.hex(12).toUpperCase() + "\"", lastModified: "2026-12-12T09:30:01+00:00", version: "2022-11-02" }, f);
      }
      if (sub3 === "upload-batch") { var srcDir = w.abs(f.get("-s", "--source") || "."), dest = f.get("--destination") || (f.raw.indexOf("-d") >= 0 ? f.raw[f.raw.indexOf("-d") + 1] : null); var cb = sa.containers[dest] || c; w.fs.walk(srcDir).forEach(function (rel) { cb.blobs[rel] = w.fs.read(srcDir + "/" + rel); ctx.out("Finished upload: " + rel, "dim"); }); w.changed("azure"); return 0; }
      if (sub3 === "list") return emit(ctx, Object.keys(c.blobs).sort().map(function (b) { return { name: b, properties: { contentLength: c.blobs[b].length, blobType: "BlockBlob", contentSettings: { contentType: /\.html?$/.test(b) ? "text/html" : "application/octet-stream" }, lastModified: "2026-12-12T09:30:01+00:00" } }; }), f, [["Name", "name"], ["Blob Type", "properties.blobType"], ["Length", "properties.contentLength"], ["Content Type", "properties.contentSettings.contentType"], ["Last Modified", "properties.lastModified"]]);
      if (sub3 === "download") { var b = f.n, out = need(f, "-f", "--file/-f"); if (c.blobs[b] == null) fail("The specified blob does not exist.\nErrorCode:BlobNotFound"); w.fs.write(w.abs(out), c.blobs[b], { owner: w.user }); return 0; }
      if (sub3 === "delete") { delete c.blobs[f.n]; w.changed("azure"); return 0; }
      fail("Try: az storage blob upload | upload-batch | list | download | delete", 2);
    }
    fail("Try: az storage account | container | blob", 2);
  };
  H.network = function (f, ctx, az, op, rest) {
    var w = az.w, sub = rest[0];
    if (op === "vnet") {
      if (sub === "create") {
        var g = needGroup(az, f.g), n = need(f, "-n", "--name/-n"), pre = f.get("--address-prefix", "--address-prefixes") || "10.0.0.0/16";
        if (!/^\d+\.\d+\.\d+\.\d+\/(\d|[12]\d|3[0-2])$/.test(pre)) fail("(InvalidAddressPrefixFormat) Address prefix " + pre + " has an invalid format.");
        var v = az.vnets[key(g.name, n)] = { name: n, group: g.name, location: f.l ? locationOk(f.l) : g.location, prefix: pre, subnets: [], sub: az.sub().id };
        if (f.get("--subnet-name")) v.subnets.push({ name: f.get("--subnet-name"), prefix: f.get("--subnet-prefix", "--subnet-prefixes") || pre.replace(/\/\d+$/, "/24"), nsg: null });
        w.changed("azure");
        return emit(ctx, { newVNet: { addressSpace: { addressPrefixes: [pre] }, name: n, location: v.location, provisioningState: "Succeeded", resourceGroup: g.name, subnets: v.subnets.map(function (s) { return { addressPrefix: s.prefix, name: s.name }; }) } }, f);
      }
      if (sub === "list") return emit(ctx, inGroupOf(az, az.vnets, f.g).map(function (v) { return { name: v.name, resourceGroup: v.group, location: v.location, addressSpace: { addressPrefixes: [v.prefix] }, subnets: v.subnets.map(function (s) { return { name: s.name, addressPrefix: s.prefix }; }) }; }), f, [["Name", "name"], ["ResourceGroup", "resourceGroup"], ["Location", "location"], ["NumSubnets", "subnets.length"], ["Prefixes", "addressSpace.addressPrefixes"]].map(function (c) { return c[1] === "addressSpace.addressPrefixes" ? ["Prefixes", "addressSpace.addressPrefixes.0"] : c; }));
      if (sub === "subnet") {
        var op2 = rest[1], vv = az.vnets[key(f.g || "", f.get("--vnet-name") || "")];
        if (!vv) fail("(ResourceNotFound) The Resource 'Microsoft.Network/virtualNetworks/" + f.get("--vnet-name") + "' under resource group '" + f.g + "' was not found.");
        if (op2 === "create") {
          var sp = need(f, "--address-prefixes", "--address-prefixes");
          if (vv.prefix.split(".").slice(0, 2).join(".") !== sp.split(".").slice(0, 2).join(".")) fail("(NetcfgSubnetRangeOutsideVnet) Subnet '" + f.n + "' is not valid because its IP address range is outside the IP address range of virtual network '" + vv.name + "' (" + vv.prefix + ").");
          if (vv.subnets.some(function (s) { return s.prefix === sp; })) fail("(NetcfgSubnetRangesOverlap) Subnet '" + f.n + "' is not valid because its IP address range overlaps with that of an existing subnet in virtual network '" + vv.name + "'.");
          vv.subnets.push({ name: need(f, "-n", "--name/-n"), prefix: sp, nsg: f.get("--network-security-group", "--nsg") || null });
          w.changed("azure"); return emit(ctx, { addressPrefix: sp, name: f.n, provisioningState: "Succeeded" }, f);
        }
        if (op2 === "list") return emit(ctx, vv.subnets.map(function (s) { return { name: s.name, addressPrefix: s.prefix, networkSecurityGroup: s.nsg ? { id: s.nsg } : null }; }), f, [["Name", "name"], ["AddressPrefix", "addressPrefix"]]);
        if (op2 === "update") { var su = vv.subnets.filter(function (s) { return s.name === f.n; })[0]; if (!su) fail("(NotFound) Subnet " + f.n + " not found"); su.nsg = f.get("--network-security-group", "--nsg") || su.nsg; w.changed("azure"); return emit(ctx, { name: su.name, addressPrefix: su.prefix, networkSecurityGroup: su.nsg ? { id: su.nsg } : null }, f); }
      }
      fail("Try: az network vnet create | list | subnet create | subnet list | subnet update", 2);
    }
    if (op === "nsg") {
      if (sub === "create") { var g2 = needGroup(az, f.g), n2 = need(f, "-n", "--name/-n"); az.nsgs[key(g2.name, n2)] = { name: n2, group: g2.name, location: g2.location, rules: [], sub: az.sub().id }; w.changed("azure"); return emit(ctx, { NewNSG: { name: n2, location: g2.location, provisioningState: "Succeeded", securityRules: [] } }, f); }
      if (sub === "list") return emit(ctx, inGroupOf(az, az.nsgs, f.g).map(function (x) { return { name: x.name, resourceGroup: x.group, location: x.location, securityRules: x.rules.map(nsgRuleJson) }; }), f, [["Name", "name"], ["ResourceGroup", "resourceGroup"], ["Location", "location"]]);
      if (sub === "rule") {
        var op3 = rest[1], nsg = az.nsgs[key(f.g || "", f.get("--nsg-name") || "")];
        if (!nsg) fail("(ResourceNotFound) The Resource 'Microsoft.Network/networkSecurityGroups/" + f.get("--nsg-name") + "' under resource group '" + f.g + "' was not found.\n  Hint: list NSGs with  az network nsg list -g " + (f.g || "GROUP") + " -o table");
        if (op3 === "list") {
          var rules = nsg.rules.slice().sort(function (a, b) { return a.priority - b.priority; });
          return emit(ctx, rules.map(nsgRuleJson), f, [["Name", "name"], ["ResourceGroup", function () { return nsg.group; }], ["Priority", "priority"], ["SourcePortRanges", "sourcePortRange"], ["SourceAddressPrefixes", "sourceAddressPrefix"], ["Access", "access"], ["Protocol", "protocol"], ["Direction", "direction"], ["DestinationPortRanges", "destinationPortRange"]].map(function (c) { return typeof c[1] === "function" ? ["ResourceGroup", "__rg"] : c; }).filter(function (c) { return c[1] !== "__rg"; }));
        }
        if (op3 === "create" || op3 === "update") {
          var name = need(f, "-n", "--name/-n"), ex = nsg.rules.filter(function (r) { return r.name === name; })[0];
          if (op3 === "update" && !ex) fail("(NotFound) Security rule " + name + " not found in " + nsg.name);
          var r = ex && op3 === "update" ? ex : { name: name, direction: "Inbound", access: "Allow", protocol: "*", src: "*", port: "*", priority: 100 };
          if (f.get("--priority")) r.priority = parseInt(f.get("--priority"), 10);
          if (op3 === "create" && !f.get("--priority")) fail("the following arguments are required: --priority", 2);
          if (r.priority < 100 || r.priority > 4096) fail("(SecurityRuleInvalidPriority) Security rule has invalid Priority. Value provided: " + r.priority + " Allowed range 100-4096.");
          if (f.ports) r.port = f.ports.join(","); else if (f.get("--destination-port-range")) r.port = f.get("--destination-port-range");
          if (f.srcs) r.src = f.srcs.join(","); else if (f.get("--source-address-prefix")) r.src = f.get("--source-address-prefix");
          if (f.get("--access")) r.access = f.get("--access"); if (f.get("--protocol")) r.protocol = f.get("--protocol"); if (f.get("--direction")) r.direction = f.get("--direction");
          var clash = nsg.rules.filter(function (x) { return x !== r && x.priority === r.priority && x.direction === r.direction; })[0];
          if (clash) fail("(SecurityRuleConflict) Security rule " + name + " conflicts with rule " + clash.name + ". Rules cannot have the same Priority and Direction. To learn more, see aka.ms/nsgrules.");
          if (!ex) nsg.rules.push(r);
          if ((r.src === "*" || r.src === "Internet" || r.src === "0.0.0.0/0") && r.access === "Allow" && /^(22|3389|3306|5432|1433)$/.test(r.port)) ctx.out("WARNING: port " + r.port + " is open to the whole internet (source " + r.src + "). Use your own IP, e.g. --source-address-prefixes 203.0.113.7/32", "warn");
          w.changed("azure");
          return emit(ctx, nsgRuleJson(r), f);
        }
        if (op3 === "delete") { nsg.rules = nsg.rules.filter(function (x) { return x.name !== f.n; }); w.changed("azure"); return 0; }
        if (op3 === "show") { var rs = nsg.rules.filter(function (x) { return x.name === f.n; })[0]; if (!rs) fail("(NotFound) Security rule " + f.n + " not found"); return emit(ctx, nsgRuleJson(rs), f); }
      }
      fail("Try: az network nsg create | list | rule create | rule list | rule update | rule delete", 2);
    }
    if (op === "public-ip" && sub === "list") return emit(ctx, Object.keys(az.vms).map(function (k) { return az.vms[k]; }).filter(function (v) { return az.inSub(v) && v.pip; }).map(function (v) { return { name: v.name + "PublicIP", resourceGroup: v.group, ipAddress: v.power === "VM deallocated" ? null : v.pip, publicIpAllocationMethod: "Static", sku: { name: "Standard" } }; }), f, [["Name", "name"], ["ResourceGroup", "resourceGroup"], ["IpAddress", "ipAddress"]]);
    fail("Try: az network vnet | nsg | public-ip", 2);
  };
  H.aks = function (f, ctx, az, op) {
    var w = az.w;
    function find() { needGroup(az, f.g); var a = az.aks[key(f.g, need(f, "-n", "--name/-n"))]; if (!a || !az.inSub(a)) fail("(ResourceNotFound) The Resource 'Microsoft.ContainerService/managedClusters/" + f.n + "' under resource group '" + f.g + "' was not found."); return a; }
    if (op === "create") {
      var g = needGroup(az, f.g), n = need(f, "-n", "--name/-n"), count = parseInt(f.get("--node-count") || "3", 10), size = f.get("--node-vm-size") || "Standard_DS2_v2";
      if (az.aks[key(g.name, n)]) fail("(OperationNotAllowed) A managed cluster named " + n + " already exists.");
      if (!SIZES[size]) fail("(InvalidParameter) The VM size of " + size + " is not supported for AKS.");
      if (!f.has("--generate-ssh-keys", "--ssh-key-value", "--no-ssh-key") && !w.fs.exists(w.env.HOME + "/.ssh/id_rsa.pub")) fail("An RSA key file or key value must be supplied to SSH Key Value. You can use --generate-ssh-keys to let CLI generate one for you");
      var a = az.aks[key(g.name, n)] = { name: n, group: g.name, location: g.location, nodeCount: count, vmSize: size, version: f.get("--kubernetes-version") || "1.30.6", fqdn: n.toLowerCase() + "-" + DA.hex(8) + ".hcp." + g.location + ".azmk8s.io", sub: az.sub().id, nodePrefix: "aks-nodepool1-" + String(Math.floor(1e7 + Math.random() * 9e7)) + "-vmss00000", autoscale: f.has("--enable-cluster-autoscaler") ? [parseInt(f.get("--min-count") || "1", 10), parseInt(f.get("--max-count") || "5", 10)] : null };
      w.changed("azure");
      ctx.out(["- Running ..", "(this takes ~5 minutes in real Azure: control plane, node pool VMs, networking)"], "dim");
      return emit(ctx, aksJson(az, a), f);
    }
    if (op === "list") return emit(ctx, inGroupOf(az, az.aks, f.g).map(function (a) { return aksJson(az, a); }), f, [["Name", "name"], ["Location", "location"], ["ResourceGroup", "resourceGroup"], ["KubernetesVersion", "kubernetesVersion"], ["CurrentKubernetesVersion", "currentKubernetesVersion"], ["ProvisioningState", "provisioningState"], ["Fqdn", "fqdn"]]);
    if (op === "show") return emit(ctx, aksJson(az, find()), f, [["Name", "name"], ["Location", "location"], ["ResourceGroup", "resourceGroup"], ["KubernetesVersion", "kubernetesVersion"], ["ProvisioningState", "provisioningState"], ["Fqdn", "fqdn"]]);
    if (op === "get-credentials") {
      var ac = find(), nodes = [];
      for (var i = 0; i < ac.nodeCount; i++) nodes.push(ac.nodePrefix + i);
      var k = DA.k8sUseCluster(w, ac.name, { server: "https://" + ac.fqdn + ":443", nodes: nodes, managed: "aks" });
      k.available = true;
      w.fs.mkdirp(w.env.HOME + "/.kube", w.user);
      w.fs.write(w.env.HOME + "/.kube/config", "apiVersion: v1\nclusters:\n- cluster:\n    server: https://" + ac.fqdn + ":443\n  name: " + ac.name + "\ncontexts:\n- context:\n    cluster: " + ac.name + "\n    user: clusterUser_" + ac.group + "_" + ac.name + "\n  name: " + ac.name + "\ncurrent-context: " + ac.name + "\nkind: Config\n", { mode: 384 });
      ctx.out("Merged \"" + ac.name + "\" as current context in " + w.env.HOME + "/.kube/config");
      return 0;
    }
    if (op === "scale") {
      var as = find(), nc = parseInt(need(f, "--node-count", "--node-count"), 10);
      as.nodeCount = nc;
      var kk = w.k8sAll && w.k8sAll[as.name];
      if (kk) { var cur = kk.nodes.length; if (nc > cur) for (var j = cur; j < nc; j++) kk.nodes.push({ name: as.nodePrefix + j, role: "<none>", ready: true, schedulable: true, cpu: 2000, mem: 4096 }); else kk.nodes = kk.nodes.slice(0, nc); w.changed("k8s"); }
      w.changed("azure"); return emit(ctx, aksJson(az, as), f);
    }
    if (op === "delete") {
      var ad = find();
      var del = function () { delete az.aks[key(ad.group, ad.name)]; DA.k8sDropCluster(w, ad.name); w.changed("azure"); };
      if (f.has("--yes", "-y")) { del(); return 0; }
      w.pending = { prompt: "Are you sure you want to perform this operation? (y/n): ", fn: function (ans) { if (/^y/i.test(ans.trim())) del(); } };
      return 0;
    }
    if (op === "get-versions") return emit(ctx, { values: [{ version: "1.31.2", isPreview: false }, { version: "1.30.6", isPreview: false, isDefault: true }, { version: "1.29.10", isPreview: false }] }, f);
    fail("Try: az aks create | list | show | get-credentials | scale | delete | get-versions", 2);
  };
  H.keyvault = function (f, ctx, az, op, rest) {
    var w = az.w;
    function vault(name) { var v = Object.keys(az.kvs).map(function (k) { return az.kvs[k]; }).filter(function (x) { return x.name === name && az.inSub(x); })[0]; if (!v) fail("The Vault '" + name + "' not found within subscription."); return v; }
    if (op === "create") {
      var g = needGroup(az, f.g), n = need(f, "-n", "--name/-n");
      if (!/^[a-zA-Z][a-zA-Z0-9-]{1,22}[a-zA-Z0-9]$/.test(n) || /--/.test(n)) fail("(VaultNameNotValid) The vault name '" + n + "' is invalid. A vault's name must be between 3-24 alphanumeric characters. The name must begin with a letter, end with a letter or digit, and not contain consecutive hyphens.");
      if (Object.keys(az.kvs).some(function (k) { return az.kvs[k].name === n; }) || ["vault", "keyvault", "secrets", "myvault", "test"].indexOf(n) >= 0) fail("(VaultAlreadyExists) The vault name '" + n + "' is already in use. Vault names are globally unique so it is possible that the name is already taken.");
      if ((az.deletedKvs || []).some(function (d) { return d.name === n; })) fail("(ConflictError) A vault with the same name already exists in deleted state. You need to either recover or purge existing key vault. Follow this link https://go.microsoft.com/fwlink/?linkid=2149745 for more information on soft delete.\n  Hint: az keyvault purge --name " + n);
      var v = az.kvs[key(g.name, n)] = { name: n, group: g.name, location: g.location, secrets: {}, sub: az.sub().id };
      w.changed("azure");
      return emit(ctx, kvJson(az, v), f);
    }
    if (op === "list") return emit(ctx, inGroupOf(az, az.kvs, f.g).map(function (v) { return { name: v.name, location: v.location, resourceGroup: v.group, id: az.rid(v.group, "Microsoft.KeyVault/vaults", v.name) }; }), f, [["Location", "location"], ["Name", "name"], ["ResourceGroup", "resourceGroup"]]);
    if (op === "show") return emit(ctx, kvJson(az, vault(need(f, "-n", "--name/-n"))), f);
    if (op === "purge") { az.deletedKvs = (az.deletedKvs || []).filter(function (d) { return d.name !== f.n; }); return 0; }
    if (op === "secret") {
      var sub = rest[0], kv = vault(need(f, "--vault-name", "--vault-name")), scope = az.rid(kv.group, "Microsoft.KeyVault/vaults", kv.name);
      var write = sub === "set" || sub === "delete";
      var allowed = write ? ["Key Vault Secrets Officer", "Key Vault Administrator"] : ["Key Vault Secrets Officer", "Key Vault Secrets User", "Key Vault Administrator"];
      if (!hasRole(az, scope, allowed)) {
        fail("(Forbidden) Caller is not authorized to perform action on resource.\nIf role assignments, deny assignments or role definitions were changed recently, please observe propagation time.\nCaller: appid=04b07795-8ddb-461a-bbee-02f9e1bf7b46;oid=" + az.user.id + ";iss=https://sts.windows.net/" + az.tenant + "/\nAction: 'Microsoft.KeyVault/vaults/secrets/" + (write ? "setSecret" : sub === "list" ? "readMetadata" : "getSecret") + "/action'\nResource: '" + scope.toLowerCase() + "/secrets/" + (f.n || "") + "'\nAssignment: (not found)\nVault: " + kv.name + ";location=" + kv.location + "\nCode: Forbidden\n  Hint: this vault uses Azure RBAC. Being Owner of the subscription does NOT let you read secrets — assign yourself a data role, e.g.\n    az role assignment create --assignee " + az.user.name + " --role \"Key Vault Secrets Officer\" --scope " + scope);
      }
      if (sub === "set") {
        var sn = need(f, "-n", "--name/-n"), val = f.get("--value");
        if (val === undefined && f.get("-f", "--file")) val = w.fs.read(w.abs(f.get("-f", "--file")));
        if (val === undefined || val === true) fail("the following arguments are required: --value or --file", 2);
        if (!/^[0-9a-zA-Z-]{1,127}$/.test(sn)) fail("(BadParameter) The request URI contains an invalid name: " + sn + "\n  (Secret names can only contain letters, numbers and hyphens — no underscores or dots.)");
        var s = kv.secrets[sn] = kv.secrets[sn] || { versions: [] };
        s.versions.push({ value: val, id: DA.hex(32) });
        w.changed("azure");
        return emit(ctx, { attributes: { enabled: true, created: "2026-12-12T09:30:01+00:00", recoveryLevel: "Recoverable+Purgeable" }, id: "https://" + kv.name + ".vault.azure.net/secrets/" + sn + "/" + s.versions[s.versions.length - 1].id, name: sn, value: val }, f);
      }
      if (sub === "show") {
        var ss = kv.secrets[need(f, "-n", "--name/-n")];
        if (!ss) fail("(SecretNotFound) A secret with (name/id) " + f.n + " was not found in this key vault. If you recently deleted this secret you may be able to recover it using the correct recovery command. For help resolving this issue, please see https://go.microsoft.com/fwlink/?linkid=2125182");
        var last = ss.versions[ss.versions.length - 1];
        return emit(ctx, { attributes: { enabled: true }, id: "https://" + kv.name + ".vault.azure.net/secrets/" + f.n + "/" + last.id, name: f.n, value: last.value }, f);
      }
      if (sub === "list") return emit(ctx, Object.keys(kv.secrets).map(function (n) { return { name: n, id: "https://" + kv.name + ".vault.azure.net/secrets/" + n, attributes: { enabled: true } }; }), f, [["Name", "name"], ["Id", "id"]]);
      if (sub === "delete") { delete kv.secrets[f.n]; w.changed("azure"); return 0; }
      fail("Try: az keyvault secret set | show | list | delete", 2);
    }
    fail("Try: az keyvault create | list | show | secret ...", 2);
  };
  H.role = function (f, ctx, az, op, rest) {
    var w = az.w;
    if (op === "definition" && rest[0] === "list") return emit(ctx, ROLES.map(function (r) { return { roleName: r, roleType: "BuiltInRole", description: r === "Owner" ? "Grants full access to manage all resources, including the ability to assign roles in Azure RBAC." : r === "Contributor" ? "Grants full access to manage all resources, but does not allow you to assign roles in Azure RBAC." : r === "Reader" ? "View all resources, but does not allow you to make any changes." : r + " (built-in role)" }; }), f, [["RoleName", "roleName"], ["RoleType", "roleType"], ["Description", "description"]]);
    if (op !== "assignment") fail("Try: az role assignment create | list | delete,  az role definition list", 2);
    var sub = rest[0];
    function scopeOk(s) {
      if (!s) return "/subscriptions/" + az.sub().id;
      var m = /^\/subscriptions\/([^/]+)(\/resourceGroups\/([^/]+))?/i.exec(s);
      if (!m) fail("(InvalidScope) The scope '" + s + "' is not valid. Use a resource ID like /subscriptions/ID/resourceGroups/NAME");
      if (m[3] && !az.findGroup(m[3])) fail("(ResourceGroupNotFound) Resource group '" + m[3] + "' could not be found.");
      return s;
    }
    if (sub === "create") {
      var who = need(f, "--assignee", "--assignee"), role = need(f, "--role", "--role"), scope = scopeOk(f.get("--scope") || (f.g ? az.rid(f.g) : null));
      var rn = ROLES.filter(function (r) { return r.toLowerCase() === String(role).toLowerCase(); })[0];
      if (!rn) fail("Role '" + role + "' doesn't exist.\n  Hint: az role definition list --query \"[].roleName\" -o tsv");
      if (!/@|^[0-9a-f-]{36}$/.test(who) && !az.sps) fail("Cannot find user or service principal in graph database for '" + who + "'. If the assignee is an appId, make sure the corresponding service principal is created with 'az ad sp create --id " + who + "'.");
      if (who === "me" || who === az.user.id) who = az.user.name;
      if (az.roles.some(function (r) { return r.principal === who && r.role === rn && r.scope === scope; })) fail("(RoleAssignmentExists) The role assignment already exists.");
      var ra = { id: scope + "/providers/Microsoft.Authorization/roleAssignments/" + guid(), principal: who, role: rn, scope: scope };
      az.roles.push(ra);
      if (rn === "Owner" || rn === "Contributor") ctx.out("WARNING: '" + rn + "' is a very broad role. Prefer the narrowest built-in role that does the job (least privilege).", "warn");
      w.changed("azure");
      return emit(ctx, { id: ra.id, principalName: who, principalType: "User", roleDefinitionName: rn, scope: scope }, f);
    }
    if (sub === "list") {
      var list = az.roles.filter(function (r) { return (!f.get("--assignee") || r.principal === f.get("--assignee")) && (!f.get("--scope") || r.scope === f.get("--scope")) && r.scope.indexOf("/subscriptions/" + az.sub().id) === 0; });
      if (f.has("--all") || true) list = [{ principal: az.user.name, role: "Owner", scope: "/subscriptions/" + az.sub().id, id: "/subscriptions/" + az.sub().id + "/providers/Microsoft.Authorization/roleAssignments/0000" }].filter(function (r) { return !f.get("--assignee") || r.principal === f.get("--assignee"); }).concat(list);
      return emit(ctx, list.map(function (r) { return { principalName: r.principal, roleDefinitionName: r.role, scope: r.scope, id: r.id }; }), f, [["Principal", "principalName"], ["Role", "roleDefinitionName"], ["Scope", "scope"]]);
    }
    if (sub === "delete") {
      var before = az.roles.length;
      az.roles = az.roles.filter(function (r) { return !((!f.get("--assignee") || r.principal === f.get("--assignee")) && (!f.get("--role") || r.role.toLowerCase() === String(f.get("--role")).toLowerCase()) && (!f.get("--scope") || r.scope === f.get("--scope"))); });
      if (before === az.roles.length) ctx.out("No matched assignments were found to delete", "warn");
      w.changed("azure"); return 0;
    }
    fail("Try: az role assignment create | list | delete", 2);
  };
  H.ad = function (f, ctx, az, op, rest) {
    if (op === "signed-in-user" && rest[0] === "show") return emit(ctx, { displayName: "Student", id: az.user.id, mail: null, userPrincipalName: az.user.name }, f);
    if (op === "sp" && rest[0] === "create-for-rbac") {
      var n = f.n || "azure-cli-" + Date.now();
      az.sps = az.sps || {}; var app = guid(); az.sps[app] = n;
      ctx.out("WARNING: The output includes credentials that you must protect. Be sure that you do not include these credentials in your code or check the credentials into your source control. For more information, see https://aka.ms/azadsp-cli", "warn");
      return emit(ctx, { appId: app, displayName: n, password: DA.rid(8) + "~" + DA.rid(30), tenant: az.tenant }, f);
    }
    fail("Try: az ad signed-in-user show | az ad sp create-for-rbac", 2);
  };
  H.configure = function (f, ctx, az) {
    var d = f.get("--defaults") || (process_defaults(f));
    void d; return 0;
  };
  function process_defaults() { return null; }

  /* ================================================= the az command */
  var GROUPS = { account: "Manage Azure subscription information.", group: "Manage resource groups and template deployments.", vm: "Manage Linux or Windows virtual machines.", storage: "Manage Azure Cloud Storage resources.", network: "Manage Azure Network resources.", aks: "Manage Azure Kubernetes Services.", keyvault: "Manage KeyVault keys, secrets, and certificates.", role: "Manage Azure role-based access control (Azure RBAC).", ad: "Manage Microsoft Entra ID (Azure AD) objects.", login: "Log in to Azure.", logout: "Log out to remove access to Azure subscriptions.", configure: "Manage Azure CLI configuration.", version: "Show the versions of Azure CLI modules and extensions." };
  cmd("az", function (args, ctx) {
    var w = ctx.world, az = w.azure, svc = args[0];
    if (!svc || svc === "-h" || svc === "--help" || svc === "help") {
      ctx.out(["", "     /\\\\", "    /  \\\\    _____   _ _  ___ _", "   / /\\\\ \\\\  |_  / | | | \\\\'__/ _\\\\", "  / ____ \\\\  / /| |_| | | |  __/", " /_/    \\\\_\\\\/___|\\\\__,_|_|  \\\\___|", "", "Welcome to the cool new Azure CLI!", "", "Group", "    az", "", "Subgroups:"].map(function (l) { return l.replace(/\\\\/g, "\\"); }));
      Object.keys(GROUPS).forEach(function (g) { ctx.out("    " + DA.pad(g, 12) + ": " + GROUPS[g]); });
      return 0;
    }
    if (svc === "version" || svc === "--version") { ctx.out(svc === "version" ? JSON.stringify({ "azure-cli": "2.67.0", "azure-cli-core": "2.67.0", extensions: {} }, null, 2) : "azure-cli                         2.67.0\n\ncore                              2.67.0\ntelemetry                          1.1.0\n\nPython location '/opt/az/bin/python3'\nConfig directory '" + w.env.HOME + "/.azure'"); return 0; }
    var f = parse(args.slice(1));
    try {
      if (svc === "login") {
        if (f.has("--service-principal")) { if (!f.get("-u", "--username") && !f.has("-u")) fail("usage error: --service-principal --username NAME --password SECRET --tenant TENANT", 2); }
        ctx.out("To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code " + DA.rid(9).toUpperCase().replace(/(.{4})(.{5})/, "$1$2") + " to authenticate.", "warn");
        ctx.out("(simulated: you completed the sign-in in the browser)", "dim");
        az.loggedIn = true;
        w.fs.mkdirp(w.env.HOME + "/.azure", w.user);
        w.fs.write(w.env.HOME + "/.azure/azureProfile.json", JSON.stringify({ subscriptions: az.subs.map(function (s) { return { id: s.id, name: s.name, isDefault: s.isDefault }; }) }, null, 2) + "\n", { mode: 384 });
        w.changed("azure");
        ctx.out("\n[Tenant and subscription selection]\n\nNo     Subscription name    Subscription ID                       Tenant\n-----  -------------------  ------------------------------------  ------------\n[1] *  Academy-Dev          " + az.subs[0].id + "  Academy\n[2]    Academy-Prod         " + az.subs[1].id + "  Academy\n\nThe default is marked with an *; the default tenant is 'Academy' and subscription is '" + az.sub().name + "' (" + az.sub().id + ").");
        return 0;
      }
      if (svc === "logout") { az.loggedIn = false; w.changed("azure"); return 0; }
      if (svc === "configure") {
        var dd = args.indexOf("--defaults");
        if (dd >= 0) { args.slice(dd + 1).filter(function (x) { return x[0] !== "-"; }).forEach(function (kv) { var p = kv.split("="); if (p[0] === "group") az.defaults.group = p[1]; if (p[0] === "location") az.defaults.location = p[1]; }); w.changed("azure"); return 0; }
        if (args.indexOf("--list-defaults") >= 0) return emit(ctx, Object.keys(az.defaults).filter(function (k) { return k !== "output"; }).map(function (k) { return { name: k, source: w.env.HOME + "/.azure/config", value: az.defaults[k] }; }), f, [["Name", "name"], ["Value", "value"]]);
        ctx.out("Use:  az configure --defaults group=NAME location=eastus"); return 0;
      }
      if (!GROUPS[svc]) {
        var best = Object.keys(GROUPS).filter(function (g) { return g[0] === svc[0]; })[0];
        fail("'" + svc + "' is misspelled or not recognized by the system." + (best ? "\n\nDid you mean 'az " + best + "' ?" : "") + "\n\nExamples from AI knowledge base:\naz group list -o table\n  List all resource groups.", 2);
      }
      if (!az.loggedIn) fail("Please run 'az login' to setup account.");
      if (!f.g && az.defaults.group && svc !== "account" && svc !== "ad") { f.g = az.defaults.group; }
      if (!f.l && az.defaults.location) f.l = az.defaults.location;
      var op = args[1];
      if (!op || op[0] === "-") { ctx.out("Group\n    az " + svc + " : " + GROUPS[svc] + "\n\nRun  az " + svc + " --help  in the real CLI for every command. Common ones are listed in this lesson's cheat sheet."); return 0; }
      var rest = args.slice(2).filter(function (x, i, arr) { return x[0] !== "-" && (i === 0 || arr[i - 1][0] !== "-" || VALUE_FLAGS.indexOf(arr[i - 1]) < 0); });
      return H[svc](f, ctx, az, op, rest);
    } catch (e) {
      if (e instanceof Fail) { E(ctx, (e.code === 2 ? "az " + svc + ": error: " : "ERROR: ") + e.msg); return e.code; }
      throw e;
    }
  }, { help: "control Microsoft Azure", group: "Cloud" });
  DA.completers = DA.completers || {};
  DA.completers.az = function (parts) {
    if (parts.length === 2) return Object.keys(GROUPS);
    var m = { group: ["create", "list", "show", "delete", "exists", "update"], vm: ["create", "list", "show", "start", "stop", "deallocate", "restart", "resize", "delete", "open-port", "list-sizes", "image"], account: ["show", "list", "set"], storage: ["account", "container", "blob"], network: ["vnet", "nsg", "public-ip"], aks: ["create", "list", "show", "get-credentials", "scale", "delete"], keyvault: ["create", "list", "show", "secret"], role: ["assignment", "definition"], ad: ["signed-in-user", "sp"] };
    return parts.length === 3 ? m[parts[1]] || [] : [];
  };
})();

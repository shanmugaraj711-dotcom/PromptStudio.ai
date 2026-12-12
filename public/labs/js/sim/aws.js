/* AWS: a small cloud account (S3, EC2, VPC, security groups, IAM) with a
   cost meter, plus the aws CLI. Terraform builds into the same account. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;

  var PRICES = { "t2.micro": 0.0116, "t3.micro": 0.0104, "t3.small": 0.0208, "t3.medium": 0.0416, "t3.large": 0.0832, "m5.large": 0.096, "m5.xlarge": 0.192, "c5.xlarge": 0.17, "r5.large": 0.126, "p3.2xlarge": 3.06 };
  var AMIS = { "ami-0c7217cdde317cfec": "ubuntu-24.04-amd64", "ami-0453ec754f44f9a4a": "al2023-ami-x86_64", "ami-04b4f1a9cf54c11d0": "ubuntu-22.04-amd64" };
  DA.awsPrices = PRICES; DA.awsAmis = AMIS;
  var TAKEN = { test: 1, "my-bucket": 1, data: 1, backup: 1, logs: 1, website: 1, "my-website": 1, images: 1, bucket: 1, "test-bucket": 1 };

  function Cloud(w) {
    this.w = w;
    this.configured = false;
    this.region = null;
    this.account = "123456789012";
    this.buckets = {};
    this.instances = {};
    this.vpcs = { "vpc-0default": { id: "vpc-0default", cidr: "172.31.0.0/16", isDefault: true, tags: {} } };
    this.subnets = { "subnet-0default": { id: "subnet-0default", vpc: "vpc-0default", cidr: "172.31.0.0/20", az: "us-east-1a", tags: {} } };
    this.sgs = { "sg-0default": { id: "sg-0default", name: "default", vpc: "vpc-0default", desc: "default VPC security group", ingress: [] } };
    this.users = {};
    this.dbs = {};
    this.nats = {};
    this.log = [];
  }
  DA.sims.cloud = { create: function (w) { return new Cloud(w); } };
  function id(prefix) { return prefix + "-0" + DA.hex(16); }

  Cloud.prototype.tick = function () {
    var self = this, changed = false;
    Object.keys(this.instances).forEach(function (k) {
      var i = self.instances[k], age = self.w.ticks - i.since;
      if (i.state === "pending" && age >= 2) { i.state = "running"; i.publicIp = i.wantsPublic ? "54." + (100 + Math.floor(Math.random() * 120)) + "." + Math.floor(Math.random() * 250) + "." + Math.floor(Math.random() * 250) : null; changed = true; }
      else if (i.state === "stopping" && age >= 2) { i.state = "stopped"; i.publicIp = null; changed = true; }
      else if (i.state === "shutting-down" && age >= 2) { i.state = "terminated"; i.publicIp = null; changed = true; }
      else if (i.state === "terminated" && age >= 30) { delete self.instances[k]; changed = true; }
    });
    if (changed) this.w.changed("cloud");
  };
  Cloud.prototype.monthly = function () {
    var items = [], total = 0;
    var self = this;
    Object.keys(this.instances).forEach(function (k) {
      var i = self.instances[k];
      if (i.state === "running" || i.state === "pending") { var c = (PRICES[i.type] || 0.05) * 730; items.push(["EC2 " + i.type + " " + (i.tags.Name || i.id.slice(0, 10)), c]); total += c; }
      if (i.state === "stopped") { items.push(["EBS disk of stopped " + (i.tags.Name || i.id.slice(0, 10)), 0.8]); total += 0.8; }
    });
    Object.keys(this.buckets).forEach(function (b) { var n = Object.keys(self.buckets[b].objects).length, c = 0.02 + n * 0.001; items.push(["S3 " + b, c]); total += c; });
    Object.keys(this.nats).forEach(function (n) { items.push(["NAT gateway " + n.slice(0, 12), 32.85]); total += 32.85; });
    Object.keys(this.dbs).forEach(function (d) { var c = self.dbs[d].class === "db.t3.micro" ? 12.41 : 99.28; items.push(["RDS " + d, c]); total += c; });
    return { items: items, total: total };
  };
  Cloud.prototype.bucketNameError = function (name) {
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(name) || /\.\./.test(name) || /^\d+\.\d+\.\d+\.\d+$/.test(name))
      return "An error occurred (InvalidBucketName) when calling the CreateBucket operation: The specified bucket is not valid.\n  Hint: bucket names are 3-63 characters, lowercase letters, numbers, dots and hyphens only (no capitals, no underscores).";
    if (TAKEN[name] && !this.buckets[name]) return "An error occurred (BucketAlreadyExists) when calling the CreateBucket operation: The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.\n  Hint: S3 names are global across ALL AWS customers. Add something unique, e.g. " + name + "-" + DA.rid(5);
    if (this.buckets[name]) return "An error occurred (BucketAlreadyOwnedByYou) when calling the CreateBucket operation: Your previous request to create the named bucket succeeded and you already own it.";
    return null;
  };
  Cloud.prototype.createBucket = function (name, tags) {
    var e = this.bucketNameError(name);
    if (e) return { error: e };
    this.buckets[name] = { name: name, region: this.region || "us-east-1", objects: {}, created: this.w.ticks, tags: tags || {}, versioning: false, public: false, blockPublic: true };
    this.w.changed("cloud");
    return { ok: this.buckets[name] };
  };
  Cloud.prototype.runInstance = function (o) {
    if (!AMIS[o.ami]) return { error: "An error occurred (InvalidAMIID.NotFound) when calling the RunInstances operation: The image id '[" + o.ami + "]' does not exist\n  Hint: AMI ids are per-region. Known ids here: " + Object.keys(AMIS).join(", ") };
    if (!PRICES[o.type]) return { error: "An error occurred (InvalidParameterValue) when calling the RunInstances operation: Invalid value '" + o.type + "' for InstanceType.\n  Hint: try t2.micro or t3.micro" };
    var sub = o.subnet || "subnet-0default";
    if (!this.subnets[sub]) return { error: "An error occurred (InvalidSubnetID.NotFound) when calling the RunInstances operation: The subnet ID '" + sub + "' does not exist" };
    var bad = (o.sgs || []).filter(function (g) { return !this.sgs[g]; }, this)[0];
    if (bad) return { error: "An error occurred (InvalidGroup.NotFound) when calling the RunInstances operation: The security group '" + bad + "' does not exist" };
    var inst = { id: id("i"), ami: o.ami, type: o.type, state: "pending", since: this.w.ticks, subnet: sub, vpc: this.subnets[sub].vpc, sgs: (o.sgs && o.sgs.length) ? o.sgs : ["sg-0default"], tags: o.tags || {}, privateIp: "10.0." + Math.floor(Math.random() * 3) + "." + (10 + Math.floor(Math.random() * 200)), wantsPublic: o.publicIp !== false, key: o.key || null };
    this.instances[inst.id] = inst;
    this.w.changed("cloud");
    return { ok: inst };
  };
  Cloud.prototype.findInstance = function (iid) { return this.instances[iid] || null; };

  /* --------------------------------------------- tiny JMESPath subset */
  function jmes(data, expr) {
    expr = expr.replace(/^['"]|['"]$/g, "");
    function step(vals, seg, flat) {
      var out = [];
      vals.forEach(function (v) {
        if (v == null) return;
        var x = seg === "" ? v : v[seg];
        if (flat) { if (Array.isArray(x)) out = out.concat(x); }
        else out.push(x);
      });
      return out;
    }
    var multi = /\.\[([^\]]+)\]$/.exec(expr), fields = null;
    if (multi) { fields = multi[1].split(",").map(function (s) { return s.trim(); }); expr = expr.slice(0, multi.index); }
    var parts = expr.split("."), vals = [data], projected = false;
    parts.forEach(function (p) {
      var m = /^([^[]*)(\[(\*|\d*)\])?$/.exec(p);
      if (!m) return;
      vals = step(vals, m[1], false);
      if (m[2]) {
        if (m[3] === "*" || m[3] === "") { var o = []; vals.forEach(function (v) { if (Array.isArray(v)) o = o.concat(v); }); vals = o; projected = true; }
        else vals = vals.map(function (v) { return Array.isArray(v) ? v[+m[3]] : undefined; });
      }
    });
    if (fields) vals = vals.map(function (v) { return fields.map(function (f) { return f.split(".").reduce(function (a, k) { return a == null ? a : a[k]; }, v); }); });
    return projected || fields ? vals : vals[0];
  }

  function print(ctx, obj, f) {
    var q = f.get("--query"), fmt = f.get("--output") || (ctx.world.cloud.output || "json");
    if (q) obj = jmes(obj, q);
    if (fmt === "text") {
      var lines = [];
      (function flat(v) { if (Array.isArray(v)) { if (v.length && !Array.isArray(v[0]) && typeof v[0] !== "object") lines.push(v.join("\t")); else v.forEach(flat); } else if (v && typeof v === "object") lines.push(Object.keys(v).map(function (k) { return typeof v[k] === "object" ? "" : v[k]; }).join("\t")); else if (v != null) lines.push(String(v)); })(obj);
      ctx.out(lines);
    } else if (fmt === "table") {
      var title = "", rows = null;
      if (obj && !Array.isArray(obj) && typeof obj === "object") {
        var ks = Object.keys(obj);
        if (ks.length === 1 && Array.isArray(obj[ks[0]])) { title = ks[0]; obj = obj[ks[0]]; }
      }
      if (Array.isArray(obj)) {
        var flat = [];
        obj.forEach(function (r) { if (Array.isArray(r) && r.length && Array.isArray(r[0])) flat = flat.concat(r); else flat.push(r); });
        if (flat.length && flat[0] && typeof flat[0] === "object" && !Array.isArray(flat[0])) {
          var cols = Object.keys(flat[0]).filter(function (k) { return typeof flat[0][k] !== "object"; });
          rows = [cols].concat(flat.map(function (r) { return cols.map(function (k) { return r[k] == null ? "None" : String(r[k]); }); }));
        } else rows = flat.map(function (r) { return (Array.isArray(r) ? r : [r]).map(function (x) { return x == null ? "None" : String(x); }); });
      } else rows = Object.keys(obj || {}).map(function (k) { return [k, typeof obj[k] === "object" ? JSON.stringify(obj[k]) : String(obj[k])]; });
      var body = rows.length ? DA.table(rows, 3) : [];
      var width = Math.max(title.length, body.reduce(function (m, l) { return Math.max(m, l.length); }, 0)) + 4;
      var bar = "+" + new Array(width + 1).join("-") + "+";
      var outl = [bar];
      if (title) { var padL = Math.floor((width - title.length) / 2); outl.push("|" + new Array(padL + 1).join(" ") + title + new Array(width - padL - title.length + 1).join(" ") + "|"); outl.push(bar); }
      body.forEach(function (l) { outl.push("|  " + DA.pad(l, width - 2) + "|"); });
      if (body.length) outl.push(bar);
      ctx.out(outl);
    } else ctx.out(JSON.stringify(obj, null, 4));
  }

  function needCreds(ctx) {
    var c = ctx.world.cloud;
    if (!c.configured) { ctx.err("Unable to locate credentials. You can configure credentials by running \"aws configure\"."); return true; }
    if (!c.region) { ctx.err("You must specify a region. You can also configure your region by running \"aws configure\"."); return true; }
    return false;
  }
  function instJson(i) {
    return { InstanceId: i.id, ImageId: i.ami, InstanceType: i.type, State: { Name: i.state }, PrivateIpAddress: i.privateIp, PublicIpAddress: i.publicIp || undefined, SubnetId: i.subnet, VpcId: i.vpc, SecurityGroups: i.sgs.map(function (g) { return { GroupId: g }; }), Tags: Object.keys(i.tags).map(function (k) { return { Key: k, Value: i.tags[k] }; }) };
  }
  function tagsFromSpec(spec) {
    var tags = {};
    if (!spec) return tags;
    var re = /Key=([^,}\]]+),Value=([^,}\]]+)/g, m;
    while ((m = re.exec(spec))) tags[m[1]] = m[2];
    return tags;
  }

  var S3 = {};
  S3.ls = function (args, ctx, c) {
    var target = args.filter(function (a) { return a[0] !== "-"; })[0];
    if (!target) {
      Object.keys(c.buckets).sort().forEach(function (b) { ctx.out("2026-12-11 09:30:01 " + b); });
      return 0;
    }
    var m = /^s3:\/\/([^/]+)\/?(.*)$/.exec(target);
    if (!m || !c.buckets[m[1]]) { ctx.err("An error occurred (NoSuchBucket) when calling the ListObjectsV2 operation: The specified bucket does not exist"); return 254; }
    var objs = c.buckets[m[1]].objects;
    Object.keys(objs).sort().filter(function (k) { return k.indexOf(m[2]) === 0; }).forEach(function (k) { ctx.out("2026-12-11 09:30:01 " + DA.lpad(objs[k].length, 10) + " " + k); });
  };
  S3.mb = function (args, ctx, c) {
    var m = /^s3:\/\/([^/]+)\/?$/.exec(args[0] || "");
    if (!m) { ctx.err("usage: aws s3 mb s3://bucket-name"); return 252; }
    var r = c.createBucket(m[1]);
    if (r.error) { ctx.err("make_bucket failed: s3://" + m[1] + " " + r.error); return 1; }
    ctx.out("make_bucket: " + m[1]);
  };
  S3.rb = function (args, ctx, c) {
    var m = /^s3:\/\/([^/]+)\/?$/.exec(args.filter(function (a) { return a[0] !== "-"; })[0] || "");
    if (!m || !c.buckets[m[1]]) { ctx.err("remove_bucket failed: An error occurred (NoSuchBucket)"); return 1; }
    if (Object.keys(c.buckets[m[1]].objects).length && args.indexOf("--force") < 0) { ctx.err("remove_bucket failed: s3://" + m[1] + " An error occurred (BucketNotEmpty) when calling the DeleteBucket operation: The bucket you tried to delete is not empty\n  Hint: aws s3 rb s3://" + m[1] + " --force  deletes the files first"); return 1; }
    Object.keys(c.buckets[m[1]].objects).forEach(function (k) { ctx.out("delete: s3://" + m[1] + "/" + k); });
    delete c.buckets[m[1]];
    ctx.out("remove_bucket: " + m[1]);
    c.w.changed("cloud");
  };
  S3.cp = function (args, ctx, c) {
    var w = ctx.world, f = DA.flags(args), src = f._[0], dst = f._[1];
    if (!src || !dst) { ctx.err("usage: aws s3 cp <LocalPath> s3://bucket/key   (or the other way round)"); return 252; }
    var ms = /^s3:\/\/([^/]+)\/?(.*)$/.exec(src), md = /^s3:\/\/([^/]+)\/?(.*)$/.exec(dst);
    if (md && !ms) {
      var b = c.buckets[md[1]];
      if (!b) { ctx.err("upload failed: " + src + " to " + dst + " An error occurred (NoSuchBucket) when calling the PutObject operation: The specified bucket does not exist"); return 1; }
      var abs = w.abs(src), node = w.fs.get(abs);
      if (!node) { ctx.err("The user-provided path " + src + " does not exist."); return 255; }
      if (node.type === "dir") {
        if (!f.has("--recursive")) { ctx.err("upload failed: " + src + " is a directory.\n  Hint: add --recursive to upload a whole folder"); return 1; }
        w.fs.walk(abs).forEach(function (rel) { var key = (md[2] ? md[2].replace(/\/$/, "") + "/" : "") + rel; b.objects[key] = w.fs.read(abs + "/" + rel); ctx.out("upload: " + src.replace(/\/$/, "") + "/" + rel + " to s3://" + md[1] + "/" + key); });
      } else {
        var key = !md[2] || /\/$/.test(md[2]) ? md[2] + src.split("/").pop() : md[2];
        b.objects[key] = node.content;
        ctx.out("upload: " + src + " to s3://" + md[1] + "/" + key);
      }
      c.w.changed("cloud");
      return 0;
    }
    if (ms && !md) {
      var bb = c.buckets[ms[1]];
      if (!bb || bb.objects[ms[2]] == null) { ctx.err("fatal error: An error occurred (404) when calling the HeadObject operation: Key \"" + ms[2] + "\" does not exist"); return 1; }
      var to = dst === "." ? ms[2].split("/").pop() : dst;
      w.fs.write(w.abs(to), bb.objects[ms[2]]);
      ctx.out("download: " + src + " to " + to);
      return 0;
    }
    ctx.err("Copying between two buckets or two local paths is not supported in this lab.");
    return 1;
  };
  S3.sync = function (args, ctx, c) { return S3.cp([args[0], args[1], "--recursive"], ctx, c); };
  S3.rm = function (args, ctx, c) {
    var f = DA.flags(args), m = /^s3:\/\/([^/]+)\/?(.*)$/.exec(f._[0] || "");
    if (!m || !c.buckets[m[1]]) { ctx.err("delete failed: NoSuchBucket"); return 1; }
    var objs = c.buckets[m[1]].objects, keys = Object.keys(objs).filter(function (k) { return f.has("--recursive") ? k.indexOf(m[2]) === 0 : k === m[2]; });
    keys.forEach(function (k) { delete objs[k]; ctx.out("delete: s3://" + m[1] + "/" + k); });
    c.w.changed("cloud");
  };

  var EC2 = {};
  EC2["describe-instances"] = function (f, ctx, c) {
    var ids = f.all("--instance-ids");
    var list = Object.keys(c.instances).map(function (k) { return c.instances[k]; }).filter(function (i) { return !ids.length || ids.indexOf(i.id) >= 0; });
    if (ids.length && !list.length) { ctx.err("An error occurred (InvalidInstanceID.NotFound) when calling the DescribeInstances operation: The instance ID '" + ids[0] + "' does not exist"); return 254; }
    var filt = f.get("--filters");
    if (filt) { var fm = /Name=instance-state-name,Values=([\w,-]+)/.exec(filt); if (fm) list = list.filter(function (i) { return fm[1].split(",").indexOf(i.state) >= 0; }); var tm = /Name=tag:(\w+),Values=([\w,-]+)/.exec(filt); if (tm) list = list.filter(function (i) { return i.tags[tm[1]] === tm[2]; }); }
    print(ctx, { Reservations: list.map(function (i) { return { Instances: [instJson(i)] }; }) }, f);
  };
  EC2["run-instances"] = function (f, ctx, c) {
    if (!f.get("--image-id")) { ctx.err("aws: error: the following arguments are required: --image-id"); return 252; }
    var n = parseInt(f.get("--count") || "1", 10), made = [];
    for (var k = 0; k < n; k++) {
      var r = c.runInstance({ ami: f.get("--image-id"), type: f.get("--instance-type") || "m1.small", subnet: f.get("--subnet-id"), sgs: f.all("--security-group-ids"), tags: tagsFromSpec(f.get("--tag-specifications")), key: f.get("--key-name") });
      if (r.error) { ctx.err(r.error); return 254; }
      made.push(r.ok);
    }
    print(ctx, { Instances: made.map(instJson) }, f);
  };
  function stateChange(newState, label) {
    return function (f, ctx, c) {
      var ids = f.all("--instance-ids"), out = [];
      if (!ids.length) { ctx.err("aws: error: the following arguments are required: --instance-ids"); return 252; }
      for (var k = 0; k < ids.length; k++) {
        var i = c.instances[ids[k]];
        if (!i) { ctx.err("An error occurred (InvalidInstanceID.NotFound) when calling the " + label + " operation: The instance ID '" + ids[k] + "' does not exist\n  Hint: copy the exact id (i-0...) from  aws ec2 describe-instances"); return 254; }
        var prev = i.state;
        if (newState === "pending" && prev !== "stopped") { ctx.err("An error occurred (IncorrectInstanceState) when calling the StartInstances operation: The instance '" + i.id + "' is not in a state from which it can be started."); return 254; }
        if (prev === "terminated") continue;
        i.state = newState; i.since = c.w.ticks;
        out.push({ InstanceId: i.id, CurrentState: { Name: newState }, PreviousState: { Name: prev } });
      }
      c.w.changed("cloud");
      var key = { stopping: "StoppingInstances", pending: "StartingInstances", "shutting-down": "TerminatingInstances" }[newState];
      var o = {}; o[key] = out;
      print(ctx, o, f);
    };
  }
  EC2["stop-instances"] = stateChange("stopping", "StopInstances");
  EC2["start-instances"] = stateChange("pending", "StartInstances");
  EC2["terminate-instances"] = stateChange("shutting-down", "TerminateInstances");
  EC2["modify-instance-attribute"] = function (f, ctx, c) {
    var i = c.instances[f.get("--instance-id")];
    if (!i) { ctx.err("An error occurred (InvalidInstanceID.NotFound)"); return 254; }
    var t = f.get("--instance-type");
    if (t) { if (i.state !== "stopped") { ctx.err("An error occurred (IncorrectInstanceState) when calling the ModifyInstanceAttribute operation: The instance '" + i.id + "' is not in the 'stopped' state.\n  Hint: stop it first — changing size needs a restart."); return 254; } i.type = t.replace(/^Value=/, ""); }
    c.w.changed("cloud");
  };
  EC2["describe-vpcs"] = function (f, ctx, c) { print(ctx, { Vpcs: Object.keys(c.vpcs).map(function (k) { var v = c.vpcs[k]; return { VpcId: v.id, CidrBlock: v.cidr, IsDefault: !!v.isDefault, State: "available", Tags: Object.keys(v.tags).map(function (t) { return { Key: t, Value: v.tags[t] }; }) }; }) }, f); };
  EC2["create-vpc"] = function (f, ctx, c) {
    var cidr = f.get("--cidr-block");
    if (!cidr || !/^\d+\.\d+\.\d+\.\d+\/(1[6-9]|2[0-8])$/.test(cidr)) { ctx.err("An error occurred (InvalidParameterValue) when calling the CreateVpc operation: Value (" + cidr + ") for parameter cidrBlock is invalid. This is not a valid CIDR block.\n  Hint: VPCs use /16 to /28, e.g. 10.0.0.0/16"); return 254; }
    var v = { id: id("vpc"), cidr: cidr, tags: tagsFromSpec(f.get("--tag-specifications")) };
    c.vpcs[v.id] = v; c.w.changed("cloud");
    print(ctx, { Vpc: { VpcId: v.id, CidrBlock: cidr, State: "pending" } }, f);
  };
  EC2["describe-subnets"] = function (f, ctx, c) { print(ctx, { Subnets: Object.keys(c.subnets).map(function (k) { var s = c.subnets[k]; return { SubnetId: s.id, VpcId: s.vpc, CidrBlock: s.cidr, AvailabilityZone: s.az }; }) }, f); };
  EC2["create-subnet"] = function (f, ctx, c) {
    var vpc = c.vpcs[f.get("--vpc-id")];
    if (!vpc) { ctx.err("An error occurred (InvalidVpcID.NotFound) when calling the CreateSubnet operation: The vpc ID '" + f.get("--vpc-id") + "' does not exist"); return 254; }
    var cidr = f.get("--cidr-block") || "";
    if (vpc.cidr.split(".").slice(0, 2).join(".") !== cidr.split(".").slice(0, 2).join(".")) { ctx.err("An error occurred (InvalidSubnet.Range) when calling the CreateSubnet operation: The CIDR '" + cidr + "' is invalid.\n  Hint: a subnet must sit inside its VPC range " + vpc.cidr + ", e.g. " + vpc.cidr.split(".").slice(0, 2).join(".") + ".1.0/24"); return 254; }
    var s = { id: id("subnet"), vpc: vpc.id, cidr: cidr, az: f.get("--availability-zone") || "us-east-1a", tags: {} };
    c.subnets[s.id] = s; c.w.changed("cloud");
    print(ctx, { Subnet: { SubnetId: s.id, VpcId: s.vpc, CidrBlock: cidr } }, f);
  };
  EC2["describe-security-groups"] = function (f, ctx, c) { print(ctx, { SecurityGroups: Object.keys(c.sgs).map(function (k) { var g = c.sgs[k]; return { GroupId: g.id, GroupName: g.name, VpcId: g.vpc, IpPermissions: g.ingress.map(function (r) { return { FromPort: r.port, ToPort: r.port, IpProtocol: r.proto, IpRanges: [{ CidrIp: r.cidr }] }; }) }; }) }, f); };
  EC2["create-security-group"] = function (f, ctx, c) {
    if (!f.get("--group-name") || !f.get("--description")) { ctx.err("aws: error: the following arguments are required: --group-name, --description"); return 252; }
    var g = { id: id("sg"), name: f.get("--group-name"), desc: f.get("--description"), vpc: f.get("--vpc-id") || "vpc-0default", ingress: [] };
    c.sgs[g.id] = g; c.w.changed("cloud");
    print(ctx, { GroupId: g.id }, f);
  };
  EC2["authorize-security-group-ingress"] = function (f, ctx, c) {
    var g = c.sgs[f.get("--group-id")];
    if (!g) { ctx.err("An error occurred (InvalidGroup.NotFound) when calling the AuthorizeSecurityGroupIngress operation: The security group '" + f.get("--group-id") + "' does not exist"); return 254; }
    var rule = { proto: f.get("--protocol") || "tcp", port: +f.get("--port"), cidr: f.get("--cidr") || "0.0.0.0/0" };
    g.ingress.push(rule);
    if ((rule.port === 22 || rule.port === 3389 || rule.port === 5432) && rule.cidr === "0.0.0.0/0") ctx.out("Warning: port " + rule.port + " is now open to the whole internet (0.0.0.0/0). Prefer your own IP, e.g. --cidr 203.0.113.7/32", "warn");
    c.w.changed("cloud");
    print(ctx, { Return: true }, f);
  };
  EC2["revoke-security-group-ingress"] = function (f, ctx, c) {
    var g = c.sgs[f.get("--group-id")];
    if (!g) { ctx.err("An error occurred (InvalidGroup.NotFound)"); return 254; }
    g.ingress = g.ingress.filter(function (r) { return !(r.port === +f.get("--port") && r.cidr === (f.get("--cidr") || "0.0.0.0/0")); });
    c.w.changed("cloud");
    print(ctx, { Return: true }, f);
  };
  EC2["describe-images"] = function (f, ctx) { print(ctx, { Images: Object.keys(AMIS).map(function (a) { return { ImageId: a, Name: AMIS[a] }; }) }, f); };
  EC2["describe-regions"] = function (f, ctx) { print(ctx, { Regions: ["us-east-1", "us-west-2", "eu-west-1", "ap-south-1"].map(function (r) { return { RegionName: r }; }) }, f); };

  var IAM = {};
  IAM["create-user"] = function (f, ctx, c) {
    var n = f.get("--user-name");
    if (!n) { ctx.err("aws: error: the following arguments are required: --user-name"); return 252; }
    if (c.users[n]) { ctx.err("An error occurred (EntityAlreadyExists) when calling the CreateUser operation: User with name " + n + " already exists."); return 254; }
    c.users[n] = { name: n, policies: [], keys: [], created: c.w.ticks };
    c.w.changed("cloud");
    print(ctx, { User: { UserName: n, Arn: "arn:aws:iam::" + c.account + ":user/" + n } }, f);
  };
  IAM["list-users"] = function (f, ctx, c) { print(ctx, { Users: Object.keys(c.users).map(function (u) { return { UserName: u, Arn: "arn:aws:iam::" + c.account + ":user/" + u }; }) }, f); };
  IAM["delete-user"] = function (f, ctx, c) {
    var u = c.users[f.get("--user-name")];
    if (!u) { ctx.err("An error occurred (NoSuchEntity) when calling the DeleteUser operation: The user with name " + f.get("--user-name") + " cannot be found."); return 254; }
    if (u.policies.length) { ctx.err("An error occurred (DeleteConflict) when calling the DeleteUser operation: Cannot delete entity, must detach all policies first."); return 254; }
    delete c.users[u.name]; c.w.changed("cloud");
  };
  IAM["attach-user-policy"] = function (f, ctx, c) {
    var u = c.users[f.get("--user-name")], arn = f.get("--policy-arn") || "";
    if (!u) { ctx.err("An error occurred (NoSuchEntity) when calling the AttachUserPolicy operation: The user with name " + f.get("--user-name") + " cannot be found."); return 254; }
    if (!/^arn:aws:iam::aws:policy\/\w+$/.test(arn)) { ctx.err("An error occurred (InvalidInput) when calling the AttachUserPolicy operation: ARN " + arn + " is not valid.\n  Example: arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess"); return 254; }
    if (u.policies.indexOf(arn) < 0) u.policies.push(arn);
    if (/AdministratorAccess/.test(arn)) ctx.out("Warning: AdministratorAccess lets this user do ANYTHING in the account. Give the smallest policy that does the job.", "warn");
    c.w.changed("cloud");
  };
  IAM["detach-user-policy"] = function (f, ctx, c) {
    var u = c.users[f.get("--user-name")];
    if (!u) { ctx.err("An error occurred (NoSuchEntity)"); return 254; }
    u.policies = u.policies.filter(function (p) { return p !== f.get("--policy-arn"); });
    c.w.changed("cloud");
  };
  IAM["list-attached-user-policies"] = function (f, ctx, c) {
    var u = c.users[f.get("--user-name")];
    if (!u) { ctx.err("An error occurred (NoSuchEntity)"); return 254; }
    print(ctx, { AttachedPolicies: u.policies.map(function (p) { return { PolicyName: p.split("/").pop(), PolicyArn: p }; }) }, f);
  };
  IAM["create-access-key"] = function (f, ctx, c) {
    var u = c.users[f.get("--user-name")];
    if (!u) { ctx.err("An error occurred (NoSuchEntity)"); return 254; }
    var k = { AccessKeyId: "AKIA" + DA.rid(16).toUpperCase(), SecretAccessKey: DA.rid(40) };
    u.keys.push(k.AccessKeyId);
    print(ctx, { AccessKey: { UserName: u.name, AccessKeyId: k.AccessKeyId, Status: "Active", SecretAccessKey: k.SecretAccessKey } }, f);
    ctx.out("Store the secret now — AWS will never show it again. Never commit it to git.", "warn");
  };

  IAM["list-access-keys"] = function (f, ctx, c) {
    var u = c.users[f.get("--user-name")];
    if (!u) { ctx.err("An error occurred (NoSuchEntity) when calling the ListAccessKeys operation: The user with name " + f.get("--user-name") + " cannot be found."); return 254; }
    u.inactive = u.inactive || {};
    print(ctx, { AccessKeyMetadata: u.keys.map(function (k) { return { UserName: u.name, AccessKeyId: k, Status: u.inactive[k] ? "Inactive" : "Active" }; }) }, f);
  };
  IAM["update-access-key"] = function (f, ctx, c) {
    var u = c.users[f.get("--user-name")], k = f.get("--access-key-id"), st = f.get("--status");
    if (!u || u.keys.indexOf(k) < 0) { ctx.err("An error occurred (NoSuchEntity) when calling the UpdateAccessKey operation: The Access Key with id " + k + " cannot be found."); return 254; }
    if (st !== "Active" && st !== "Inactive") { ctx.err("aws: error: argument --status: Invalid choice, valid choices are: Active | Inactive"); return 252; }
    u.inactive = u.inactive || {}; if (st === "Inactive") u.inactive[k] = true; else delete u.inactive[k];
    c.w.changed("cloud");
  };
  IAM["delete-access-key"] = function (f, ctx, c) {
    var u = c.users[f.get("--user-name")], k = f.get("--access-key-id");
    if (!u || u.keys.indexOf(k) < 0) { ctx.err("An error occurred (NoSuchEntity) when calling the DeleteAccessKey operation: The Access Key with id " + k + " cannot be found."); return 254; }
    u.keys = u.keys.filter(function (x) { return x !== k; }); if (u.inactive) delete u.inactive[k];
    c.w.changed("cloud");
  };

  cmd("aws", function (args, ctx) {
    var w = ctx.world, c = w.cloud, svc = args[0], op = args[1];
    var f = DA.flags(args.slice(2), { values: ["--instance-ids", "--image-id", "--instance-type", "--count", "--subnet-id", "--security-group-ids", "--tag-specifications", "--key-name", "--cidr-block", "--vpc-id", "--group-name", "--description", "--group-id", "--protocol", "--port", "--cidr", "--user-name", "--policy-arn", "--query", "--output", "--region", "--filters", "--availability-zone", "--instance-id", "--bucket", "--acl", "--versioning-configuration", "--public-access-block-configuration", "--profile", "--access-key-id", "--status"] });
    if (f.get("--region")) c._regionOverride = f.get("--region");
    if (!svc || svc === "help" || svc === "--help") { ctx.out(["usage: aws <service> <command> [options]", "", "Services in this lab:  s3  ec2  iam  sts  configure", "Examples:", "  aws configure", "  aws s3 ls", "  aws ec2 describe-instances --output table --query 'Reservations[*].Instances[*].[InstanceId,State.Name]'"]); return 0; }
    if (svc === "--version") { ctx.out("aws-cli/2.17.0 Python/3.11.9 Linux/6.8.0"); return 0; }
    if (svc === "configure") {
      if (op === "list") { ctx.out(DA.table([["Name", "Value", "Type"], ["access_key", c.configured ? "****************" + c.keyTail : "<not set>", c.configured ? "shared-credentials-file" : "None"], ["secret_key", c.configured ? "****************" : "<not set>", c.configured ? "shared-credentials-file" : "None"], ["region", c.region || "<not set>", c.region ? "config-file" : "None"]], 4)); return 0; }
      if (op === "set") { if (args[2] === "region") c.region = args[3]; if (args[2] === "output") c.output = args[3]; return 0; }
      if (op === "get") { if (args[2] === "region") ctx.out(c.region || ""); return 0; }
      var answers = [];
      var qs = ["AWS Access Key ID [" + (c.configured ? "****" + c.keyTail : "None") + "]: ", "AWS Secret Access Key [" + (c.configured ? "****" : "None") + "]: ", "Default region name [" + (c.region || "None") + "]: ", "Default output format [" + (c.output || "None") + "]: "];
      var ask = function (i) {
        w.pending = { prompt: qs[i], secret: i === 1, fn: function (ans, pctx) {
          answers[i] = ans.trim();
          if (i < 3) { ask(i + 1); return; }
          if (answers[0]) { c.configured = true; c.keyTail = answers[0].slice(-4); }
          if (answers[2]) c.region = answers[2];
          if (answers[3]) c.output = answers[3];
          if (!c.configured) { pctx.err("No access key entered — credentials are still not configured."); return; }
          w.fs.mkdirp(w.env.HOME + "/.aws", w.user);
          w.fs.write(w.env.HOME + "/.aws/credentials", "[default]\naws_access_key_id = " + answers[0] + "\naws_secret_access_key = " + (answers[1] ? "******** (hidden)" : "") + "\n", { mode: 384 });
          w.fs.write(w.env.HOME + "/.aws/config", "[default]\nregion = " + (c.region || "") + "\noutput = " + (c.output || "json") + "\n");
          c.w.changed("cloud");
          pctx.out("Saved to ~/.aws/credentials and ~/.aws/config", "ok");
        } };
      };
      ask(0);
      return 0;
    }
    if (needCreds(ctx)) return 253;
    if (svc === "sts" && op === "get-caller-identity") { print(ctx, { UserId: "AIDA" + "STUDENTEXAMPLE", Account: c.account, Arn: "arn:aws:iam::" + c.account + ":user/student" }, f); return 0; }
    if (svc === "s3") {
      if (!S3[op]) { ctx.err("aws s3: commands are ls, mb, rb, cp, sync, rm"); return 252; }
      return S3[op](args.slice(2), ctx, c);
    }
    if (svc === "s3api") {
      var b = c.buckets[f.get("--bucket")];
      if (!b) { ctx.err("An error occurred (NoSuchBucket) when calling the " + op + " operation: The specified bucket does not exist"); return 254; }
      if (op === "put-bucket-versioning") { b.versioning = /Enabled/.test(f.get("--versioning-configuration") || ""); c.w.changed("cloud"); return 0; }
      if (op === "get-bucket-versioning") { print(ctx, b.versioning ? { Status: "Enabled" } : {}, f); return 0; }
      if (op === "put-public-access-block") { b.blockPublic = /BlockPublicAcls=true/.test(f.get("--public-access-block-configuration") || ""); if (b.blockPublic) b.public = false; c.w.changed("cloud"); return 0; }
      if (op === "put-bucket-acl") {
        if (/public/.test(f.get("--acl") || "")) {
          if (b.blockPublic) { ctx.err("An error occurred (AccessDenied) when calling the PutBucketAcl operation: Access Denied\n  (Block Public Access is ON for this bucket — that is the safe default.)"); return 254; }
          b.public = true; ctx.out("Warning: anyone on the internet can now read this bucket.", "warn");
        } else b.public = false;
        c.w.changed("cloud"); return 0;
      }
      if (op === "list-objects-v2") { print(ctx, { Contents: Object.keys(b.objects).map(function (k) { return { Key: k, Size: b.objects[k].length }; }) }, f); return 0; }
      ctx.err("aws s3api: supported here: put-bucket-versioning, get-bucket-versioning, put-public-access-block, put-bucket-acl, list-objects-v2");
      return 252;
    }
    if (svc === "ec2") { if (!EC2[op]) { ctx.err("aws ec2: unknown command '" + op + "'.\n  Try: describe-instances, run-instances, stop-instances, start-instances, terminate-instances, describe-vpcs, create-vpc, create-subnet, create-security-group, authorize-security-group-ingress"); return 252; } return EC2[op](f, ctx, c); }
    if (svc === "iam") { if (!IAM[op]) { ctx.err("aws iam: try create-user, list-users, attach-user-policy, list-attached-user-policies, detach-user-policy, create-access-key, list-access-keys, update-access-key, delete-access-key, delete-user"); return 252; } return IAM[op](f, ctx, c); }
    if (svc === "ce" || svc === "billing") {
      var m = c.monthly();
      ctx.out("Estimated monthly cost if everything keeps running:", "b");
      m.items.forEach(function (it) { ctx.out("  " + DA.pad(it[0], 44) + "$" + it[1].toFixed(2)); });
      ctx.out("  " + DA.pad("TOTAL", 44) + "$" + m.total.toFixed(2), m.total > 50 ? "err" : "ok");
      return 0;
    }
    ctx.err("aws: error: argument command: Invalid choice: '" + svc + "'\n  Services in this lab: s3, s3api, ec2, iam, sts, ce, configure");
    return 252;
  }, { help: "control AWS", group: "Cloud" });
  DA.completers = DA.completers || {};
  DA.completers.aws = function (parts) {
    if (parts.length === 2) return ["s3", "s3api", "ec2", "iam", "sts", "configure", "ce"];
    var m = { s3: Object.keys(S3), ec2: Object.keys(EC2), iam: Object.keys(IAM), sts: ["get-caller-identity"] };
    return parts.length === 3 ? m[parts[1]] || [] : [];
  };
})();

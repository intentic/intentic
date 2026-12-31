import bpy, math, random, mathutils
bpy.context.preferences.view.show_splash = False
bpy.context.preferences.view.ui_scale = 1.5
random.seed(4)
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()

def material(name, base, tip=None, rough=.45, sub=0.0, metallic=0.0, coat=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; p = nt.nodes["Principled BSDF"]
    p.inputs["Roughness"].default_value = rough
    p.inputs["Metallic"].default_value = metallic
    if sub: p.inputs["Subsurface Weight"].default_value = sub; p.inputs["Subsurface Radius"].default_value = (.4,.16,.12)
    if coat: p.inputs["Coat Weight"].default_value = coat
    if tip is None: p.inputs["Base Color"].default_value = (*base, 1)
    else:
        a = nt.nodes.new("ShaderNodeAttribute"); a.attribute_name = "along"
        r = nt.nodes.new("ShaderNodeValToRGB"); r.color_ramp.elements[0].color = (*base,1); r.color_ramp.elements[1].color = (*tip,1)
        r.color_ramp.elements[0].position = .18; r.color_ramp.elements[1].position = .95
        nt.links.new(a.outputs["Fac"], r.inputs["Fac"]); nt.links.new(r.outputs["Color"], p.inputs["Base Color"])
    return m

pink = material("Petal", (1,.80,.66), (.90,.10,.26), .42, .2)
green = material("Leaf", (.03,.17,.09), (.10,.34,.14), .42, 0, 0, .3)
gold = material("Stamen", (1,.55,.08), None, .4)
pod = material("Pod", (.55,.62,.12), None, .5)
water = material("Water", (.006,.035,.06), None, .06, 0, 0, 1)

def petal(name, length, width, curl, cup, lean, turn, lift, mat):
    U, V = 14, 8; verts=[]; along=[]; faces=[]
    for i in range(U+1):
        t = i/U
        w = width * (math.sin(math.pi*min(1,t*.93+.05))**.78) * (1-.22*t)
        a = lean + curl*(t**1.6)
        # walk along the petal's bend
        s = t*length
        y = s*math.cos(lean+curl*(t**1.6)*.55); z = s*math.sin(lean+curl*(t**1.6)*.55)
        for j in range(V+1):
            v = j/V*2-1
            up = cup*(v*v)*w
            verts.append((v*w, y - up*math.sin(a), z + up*math.cos(a)))
            along.append(t)
    for i in range(U):
        for j in range(V):
            a=i*(V+1)+j; faces.append((a,a+1,a+V+2,a+V+1))
    me=bpy.data.meshes.new(name); me.from_pydata(verts,[],faces); me.update()
    at=me.attributes.new("along","FLOAT","POINT")
    for k,x in enumerate(along): at.data[k].value=x
    me.polygons.foreach_set("use_smooth",[True]*len(me.polygons))
    o=bpy.data.objects.new(name,me); o.data.materials.append(mat)
    o.rotation_euler=(0,0,turn); o.location=(0,0,lift)
    so=o.modifiers.new("Solidify","SOLIDIFY"); so.thickness=.018
    su=o.modifiers.new("Subdivision","SUBSURF"); su.levels=2
    return o

def coll(name):
    c=bpy.data.collections.new(name); bpy.context.scene.collection.children.link(c); return c

def bloom(at, size, opened, name):
    c=coll(name); empty=bpy.data.objects.new(name,None); empty.empty_display_size=.3; empty.location=at; empty.scale=(size,)*3; c.objects.link(empty)
    rings=[(7,1.9,.50,.10,.42,.0),(9,1.95,.54,.42,.42,.03),(9,1.85,.52,.78,.44,.07),(8,1.6,.46,1.08,.48,.12),(6,1.3,.38,1.32,.52,.16)]
    n=1
    for k,(count,length,width,lean,cup,lift) in enumerate(rings):
        lean = lean + (1-opened)*(1.38-lean)
        for i in range(count):
            o=petal(f"{name}.petal.{n:02d}",length*random.uniform(.95,1.05),width,.55-.1*k,cup,lean+random.uniform(-.05,.05),i/count*2*math.pi+k*.37+random.uniform(-.05,.05),lift,pink)
            o.parent=empty; c.objects.link(o); n+=1
    if opened>.6:
        bpy.ops.mesh.primitive_cone_add(vertices=40,radius1=.16,radius2=.30,depth=.34,location=(0,0,.36)); o=bpy.context.object; o.name=name+".pod"; o.data.materials.append(pod)
        b=o.modifiers.new("Bevel","BEVEL"); b.width=.04; b.segments=4; bpy.ops.object.shade_smooth(); o.parent=empty
        for cc in list(o.users_collection): cc.objects.unlink(o)
        c.objects.link(o)
        for i in range(54):
            a=i*2.399; r=.34+.02*(i%3)
            bpy.ops.mesh.primitive_cylinder_add(vertices=8,radius=.012,depth=.42,location=(math.cos(a)*r,math.sin(a)*r,.36)); o=bpy.context.object
            o.rotation_euler=(0,.42,a); o.name=f"{name}.stamen.{i:02d}"; o.data.materials.append(gold); o.parent=empty
            for cc in list(o.users_collection): cc.objects.unlink(o)
            c.objects.link(o)
    return empty

main=bloom((0,0,.12),1.0,1.0,"Lotus")
bud=bloom((-2.7,1.5,.55),.62,.12,"Bud")

leaves=coll("Leaves")
def pad(at,r,turn,tilt=0):
    N,M=64,7; verts=[(0,0,.0)]; along=[0]; faces=[]
    for m in range(1,M+1):
        for i in range(N+1):
            a=.16+(2*math.pi-.32)*i/N; q=m/M
            rr=r*q*(1+.025*math.sin(a*7)*q); z=.05*r*(q**6)+.012*r*math.sin(a*9)*q*q
            verts.append((math.cos(a)*rr,math.sin(a)*rr,z)); along.append(q)
    for i in range(N): faces.append((0,1+i,2+i))
    for m in range(M-1):
        for i in range(N):
            a=1+m*(N+1)+i; faces.append((a,a+N+1,a+N+2,a+1))
    me=bpy.data.meshes.new("Leaf"); me.from_pydata(verts,[],faces); me.update()
    at_=me.attributes.new("along","FLOAT","POINT")
    for k,x in enumerate(along): at_.data[k].value=x
    me.polygons.foreach_set("use_smooth",[True]*len(me.polygons))
    o=bpy.data.objects.new("Leaf",me); o.data.materials.append(green); o.location=at; o.rotation_euler=(tilt,0,turn)
    s=o.modifiers.new("Solidify","SOLIDIFY"); s.thickness=.03
    leaves.objects.link(o)
for at,r,t in [((-2.1,-.9,.03),1.25,.6),((2.4,.9,.04),1.45,2.4),((.6,2.7,.03),1.2,4.1),((2.5,-1.9,.03),.95,3.4),((-3.9,.6,.04),1.05,5.4),((-.7,-2.9,.03),.85,1.7),((4.7,-.6,.03),.8,.3),((-1.6,3.7,.03),1.0,2.9)]: pad(at,r,t)

w=coll("Pond")
bpy.ops.mesh.primitive_plane_add(size=400); o=bpy.context.object; o.name="Water"; o.data.materials.append(water)
for cc in list(o.users_collection): cc.objects.unlink(o)
w.objects.link(o)
nt=water.node_tree; noise=nt.nodes.new("ShaderNodeTexNoise"); noise.inputs["Scale"].default_value=1.6; bump=nt.nodes.new("ShaderNodeBump"); bump.inputs["Strength"].default_value=.09
nt.links.new(noise.outputs["Fac"],bump.inputs["Height"]); nt.links.new(bump.outputs["Normal"],nt.nodes["Principled BSDF"].inputs["Normal"])

def light(kind,name,loc,energy,color,size=2):
    d=bpy.data.lights.new(name,kind); d.energy=energy; d.color=color; d.specular_factor=0
    if kind=="AREA": d.size=size
    o=bpy.data.objects.new(name,d); o.location=loc
    o.rotation_euler=(mathutils.Vector((0,0,.6))-mathutils.Vector(loc)).to_track_quat("-Z","Y").to_euler(); w.objects.link(o)
light("AREA","Sunset",(-5.5,6,3.4),1300,(1,.62,.34),3)
light("AREA","Sky",(4,-5,6.5),900,(.86,.88,1),5)
light("AREA","Rim",(4,6,3),700,(1,.5,.42),2)
world=bpy.context.scene.world or bpy.data.worlds.new("World"); bpy.context.scene.world=world; world.use_nodes=True
world.node_tree.nodes["Background"].inputs[0].default_value=(.05,.045,.10,1); world.node_tree.nodes["Background"].inputs[1].default_value=1

cam=bpy.data.cameras.new("Camera"); cam.lens=62; co=bpy.data.objects.new("Camera",cam); w.objects.link(co)
co.location=(3.7,-6.6,3.7); co.rotation_euler=(mathutils.Vector((-.25,.15,.62))-co.location).to_track_quat("-Z","Y").to_euler()
sc=bpy.context.scene; sc.camera=co; sc.render.resolution_x=1600; sc.render.resolution_y=1000; sc.name="Pond"
sc.view_settings.look="AgX - Medium High Contrast" if "AgX - Medium High Contrast" in [l.name for l in []] else sc.view_settings.look

def view():
    ob=bpy.data.objects["Lotus.petal.12"]
    bpy.ops.object.select_all(action="DESELECT") if bpy.context.mode=="OBJECT" else None
    ob.select_set(True); bpy.context.view_layer.objects.active=ob
    for win in bpy.context.window_manager.windows:
        win.cursor_warp(2398, 1)
        for area in win.screen.areas:
            if area.type=="VIEW_3D":
                sp=area.spaces[0]; sp.shading.type="RENDERED"; sp.overlay.show_floor=False; sp.overlay.show_axis_x=False; sp.overlay.show_axis_y=False
                sp.overlay.show_extras=False; sp.overlay.show_cursor=False; sp.overlay.show_relationship_lines=False
                r=sp.region_3d; r.view_perspective="PERSP"; sp.lens=58
                q=co.rotation_euler.to_quaternion(); r.view_rotation=q; r.view_location=(-.1,.3,.86); r.view_distance=7.9
    return None
bpy.app.timers.register(view, first_interval=1.5)
